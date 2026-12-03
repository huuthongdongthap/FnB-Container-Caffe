import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { createOrder, http } from './local-flow-api.mjs';
import { REVIEW_PASSWORD } from './local-runtime.mjs';

const origin = 'http://127.0.0.1:5197';
const coffee = 'Cà phê kiểm thử local';
const walletEmail = 'customer-default@local-review.test';
const cart = page => page.evaluate(() => JSON.parse(localStorage.getItem('aura_cart_v3') || '[]'));

export async function addCoffee(page, note, quantity = 1, menuPath = '/menu') {
  await page.goto(`${origin}${menuPath}`);
  await page.locator(`article[aria-label="${coffee}"] button`).last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill(note);
  for (let n = 1; n < quantity; n++) await dialog.getByRole('button', { name: 'Tăng số lượng' }).click();
  await dialog.getByRole('button', { name: /thêm vào giỏ/i }).click();
  await expect.poll(async () => (await cart(page)).length).toBe(1);
}

export async function runJourneyChecks(runtime, newContext, check) {
  async function scenario(id, verify, storage) {
    const { session, page } = await newContext(storage);
    try {
      page.setDefaultTimeout(10000);
      await verify(page);
      check(id, true, 'user-visible journey completes', {});
    } catch (error) {
      check(id, false, 'user-visible journey completes', { error: String(error).split('\n').slice(0, 8).join('\n') });
    } finally { await session.close(); }
  }

  await scenario('browser-wallet-preserves-guest-cart', async page => {
    await addCoffee(page, 'Ly mang đi', 2);
    const before = await cart(page);
    assert.equal(before[0].quantity, 2);
    await page.goto(`${origin}/checkout`);
    const guestName = 'Khách chưa đăng nhập';
    await page.getByPlaceholder('Ví dụ: Nguyễn Văn A').fill(guestName);
    await page.getByPlaceholder('0901 234 567').fill('0901112323');
    await page.getByRole('link', { name: /Đăng nhập tra cứu ví/i }).click();
    await page.getByRole('button', { name: /Email & Mật khẩu/i }).waitFor();
    const continuation = await page.evaluate(() => {
      const nonce = new URLSearchParams(location.search).get('walletCart');
      const marker = JSON.parse(sessionStorage.getItem('aura_wallet_cart_transfer_v1') || 'null');
      return { path: location.pathname, hasNonce: Boolean(nonce), matchesMarker: Boolean(nonce && nonce === marker?.token) };
    });
    check('browser-wallet-account-entry', continuation.path === '/account' && continuation.matchesMarker,
      'same-tab account navigation carries its wallet continuation', continuation);
    await page.getByRole('button', { name: /Email & Mật khẩu/i }).click();
    await page.getByLabel('Email').fill(walletEmail);
    await page.getByLabel('Mật khẩu').fill(REVIEW_PASSWORD);
    const login = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/login');
    await page.getByRole('button', { name: /Đăng nhập bằng Email/i }).click();
    assert.equal((await login).status(), 200);
    await page.waitForURL(url => url.origin === origin && url.pathname === '/checkout');
    await expect(page.getByText(coffee, { exact: true }).first()).toBeVisible();
    await expect(page.getByPlaceholder('Ví dụ: Nguyễn Văn A')).not.toHaveValue(guestName);
    await expect(page.getByPlaceholder('0901 234 567')).not.toHaveValue('0901112323');
    assert.deepEqual(await cart(page), before);
  });

  const login = await http(runtime, '/api/auth/login', { method: 'POST', body: { email: walletEmail, password: REVIEW_PASSWORD } });
  assert.equal(login.status, 200);
  const auth = { aura_auth_token: login.body.token, aura_auth_user: JSON.stringify(login.body.user) };
  // Price the selected option in the isolated D1 fixture, not in the cart.
  await runtime.db.prepare('UPDATE modifier_choices SET price_delta = 3000 WHERE id = ?').bind('mc_ice_less').run();
  // Both rows have the same catalog item and choice; only the barista instructions differ.
  const variants = ['Ly cho An', 'Ly cho Bình'].map((notes, i) => ({
    product_id: 'review-coffee', name: coffee, quantity: i + 1, price: 20000, modifiers: ['Ít đá'], notes,
  }));
  const order = await createOrder(runtime, 'cod', 'Local reorder variants', {
    customer_phone: '0908887776', items: variants, total: 69000,
  }, login.body.token);
  assert.equal(order.response.status, 201);
  assert.equal(order.row.total, 69000);
  for (const [source, endpoint] of [['detail', `/api/orders/${order.id}`], ['history', '/api/orders?limit=50']]) {
    const response = await http(runtime, endpoint, { token: login.body.token });
    const data = source === 'detail' ? response.body.data : response.body.data?.orders?.find(row => row.id === order.id);
    const projected = data?.items?.map(line => [line.notes, line.quantity, line.menuItemId, line.unitPriceCents]);
    const expected = variants.map(line => [line.notes, line.quantity, line.product_id, 23000]);
    check(`api-reorder-${source}-variants`, response.status === 200 && JSON.stringify(projected) === JSON.stringify(expected), expected, projected);
  }
  const guest = await createOrder(runtime, 'cod', 'Local note privacy', { items: [variants[0]], total: 23000 });
  assert.equal(guest.response.status, 201);
  const publicTrack = await http(runtime, `/api/orders/${guest.id}/track`);
  check('api-public-track-redacts-item-note', publicTrack.status === 200 && publicTrack.body.data?.items?.[0]?.notes === null,
    'public tracking omits private instructions', { status: publicTrack.status, redacted: publicTrack.body.data?.items?.[0]?.notes === null });
  const confirmation = `${origin}/order-success?order_id=${encodeURIComponent(order.id)}`;
  const reorder = page => page.getByRole('button', { name: /đặt lại|reorder/i }).first();
  await scenario('browser-old-confirmation-preserves-new-cart', async page => {
    await addCoffee(page, 'Giỏ mới');
    const before = await cart(page);
    await page.goto(confirmation);
    await expect(reorder(page)).toBeVisible();
    assert.deepEqual(await cart(page), before);
  }, auth);
  for (const [entry, url] of [['confirmation', confirmation], ['account', `${origin}/account`]]) {
    await scenario(`browser-reorder-${entry}-variants`, async page => {
      await page.goto(url);
      await reorder(page).click();
      await page.waitForURL(entry === 'account' ? '**/checkout*' : '**/menu*');
      const lines = await cart(page);
      assert.equal(lines.length, 2);
      for (const variant of variants) {
        const line = lines.find(item => item.notes === variant.notes);
        assert.ok(line, `missing variant: ${variant.notes}`);
        assert.equal(line.productId, variant.product_id);
        assert.equal(line.quantity, variant.quantity);
        assert.deepEqual(line.modifiers, variant.modifiers);
      }
      assert.equal(lines.reduce((sum, line) => sum + line.price * line.quantity, 0), order.row.total);
      if (entry === 'account') {
        await page.getByPlaceholder('Ví dụ: Nguyễn Văn A').fill('Reordered from account');
        await page.getByPlaceholder('0901 234 567').fill('0908887776');
        await page.getByRole('button', { name: /Mang đi/ }).click();
        await page.locator('label').filter({ has: page.locator('input[name="payment"][value="cod"]') }).click();
        const created = page.waitForResponse(r => new URL(r.url()).pathname === '/api/orders' && r.request().method() === 'POST');
        await page.locator('button[type="submit"]').click();
        const response = await created;
        assert.equal(response.status(), 201);
        const id = (await response.json()).data.id;
        const persisted = await runtime.db.prepare('SELECT total,items FROM orders WHERE id = ?').bind(id).first();
        assert.equal(persisted.total, 69000);
        assert.deepEqual(JSON.parse(persisted.items).map(i => [i.notes, i.quantity, i.unitPriceCents]),
          variants.map(i => [i.notes, i.quantity, 23000]));
      }
    }, auth);
  }

  const staff = await http(runtime, '/api/auth/login', { method: 'POST', body: { email: 'kitchen-default@local-review.test', password: REVIEW_PASSWORD } });
  assert.equal(staff.status, 200);
  const staffAuth = { aura_auth_token: staff.body.token, aura_auth_user: JSON.stringify(staff.body.user) };
  await runtime.db.prepare(`INSERT INTO staff_shifts (tenant_id,staff_id,staff_name,role,date,shift,attendance_state)
    VALUES ('default','kitchen-default','Local Kitchen','kitchen',date('now','+7 hours'),'morning','scheduled')`).run();
  await scenario('browser-shift-scheduled-active-completed', async page => {
    const clockIn = page.getByRole('button', { name: /Vào ca|clock in/i });
    const clockOut = page.getByRole('button', { name: /Kết ca|clock out/i });
    const openShift = async path => {
      await page.goto(origin + path);
      await page.getByRole('button', { name: /ca trực|chấm công|shift attendance/i }).first().click();
    };
    for (const route of ['/mobile/kds', '/kds']) {
      await openShift(route);
      await expect(clockIn).toBeEnabled();
      await expect(clockOut).toBeDisabled();
    }
    await clockIn.click();
    await expect(clockOut).toBeEnabled();
    await openShift('/mobile/kds');
    await expect(clockIn).toBeDisabled();
    await expect(clockOut).toBeEnabled();
    await clockOut.click();
    await expect(clockIn).toBeEnabled();
    await openShift('/kds');
    await expect(clockIn).toBeEnabled();
    await expect(clockOut).toBeDisabled();
  }, staffAuth);
}
