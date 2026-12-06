/**
 * Spend Cashback Handler - POST /api/loyalty/spend-cashback
 * Deduct cashback wallet balance toward an order with validation.
 */
import type { Context } from 'hono';
import { spendCashbackSchema } from '../../lib/validators';
import type { Env } from '../../types/env';
import type { Customer, CashbackWallet } from '../../types/models';

const MIN_ORDER_TO_SPEND = 20000;

function makeCashbackTxId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `cb_${Date.now()}_${rand}`;
}

export async function handleSpendCashback(c: Context<{ Bindings: Env }>) {
  const cust = c.get('customer') as unknown as Customer;
  const db = c.env.AURA_DB;
  const body = await c.req.json() as Record<string, unknown>;
  const parsed = spendCashbackSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }
  const { order_id, amount } = parsed.data;

  const custAny = cust as unknown as { tenant_id?: string | null; tenantId?: string | null };
  const custTenantRaw = custAny.tenant_id ?? custAny.tenantId;
  const custTenant = (custTenantRaw && String(custTenantRaw).trim()) || '';
  const storeTenant = custTenant || 'default';
  const queryTenant = (
    c.req?.query?.('tenant_id') ||
    c.req?.query?.('tenantId') ||
    c.req?.query?.('store_id') ||
    c.req?.query?.('storeId') ||
    ''
  ).trim();
  const headerTenant = (
    c.req?.header?.('X-Tenant-ID') ||
    c.req?.header?.('x-tenant-id') ||
    c.req?.header?.('X-Store-ID') ||
    c.req?.header?.('x-store-id') ||
    ''
  ).trim();
  if (queryTenant && headerTenant && queryTenant !== headerTenant) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }
  const requestedTenant = queryTenant || headerTenant;
  if (
    custTenant === '*' ||
    custTenant.toLowerCase() === 'hq' ||
    (requestedTenant && (requestedTenant === '*' || requestedTenant.toLowerCase() === 'hq' || requestedTenant !== storeTenant)) ||
    (custTenant && custTenant !== storeTenant)
  ) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }

  let existingSpend: { id: string } | null = null;
  try {
    existingSpend = await db.prepare(
      "SELECT id FROM cashback_transactions WHERE order_id = ? AND type = 'spend' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
    ).bind(order_id, storeTenant).first<{ id: string }>();
  } catch (spendCheckErr) {
    if (storeTenant !== 'default') {
      throw spendCheckErr;
    }
    existingSpend = await db.prepare(
      "SELECT id FROM cashback_transactions WHERE order_id = ? AND type = 'spend' LIMIT 1"
    ).bind(order_id).first<{ id: string }>();
  }
  if (existingSpend) {
    return c.json({ success: false, error: 'Ví đã được dùng cho đơn này' }, 409);
  }

  const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(order_id).first<{
    total_amount?: number;
    total?: number;
    cashback_used?: number | null;
    cashback_used_vnd?: number | null;
    customer_id?: string | null;
    customer_phone?: string | null;
    tenant_id?: string | null;
    status?: string | null;
    payment_status?: string | null;
  }>();
  if (!order) {
    return c.json({ success: false, error: 'Order not found' }, 404);
  }
  const ALLOWED_SPEND_ORDER_STATUSES = new Set(['pending', 'confirmed', 'preparing']);
  const orderStatus = order.status ? String(order.status).trim().toLowerCase() : 'pending';
  const paymentStatus = order.payment_status ? String(order.payment_status).trim().toLowerCase() : 'unpaid';
  if (
    !ALLOWED_SPEND_ORDER_STATUSES.has(orderStatus) ||
    paymentStatus === 'refunded' ||
    paymentStatus === 'failed' ||
    paymentStatus === 'cancelled' ||
    paymentStatus === 'canceled' ||
    paymentStatus === 'paid' ||
    paymentStatus === 'completed'
  ) {
    return c.json({ success: false, error: 'Order is not eligible for cashback spend' }, 400);
  }
  if ('customer_id' in order && order.customer_id !== undefined) {
    const orderCustId = order.customer_id ? String(order.customer_id).trim() : '';
    const phoneMatch = Boolean(
      !orderCustId &&
      order.customer_phone &&
      cust.phone &&
      String(order.customer_phone).trim() === String(cust.phone).trim()
    );
    if (orderCustId !== cust.id && !phoneMatch) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
  }
  if (Number(order.cashback_used ?? order.cashback_used_vnd ?? 0) > 0) {
    return c.json({ success: false, error: 'Ví đã được dùng cho đơn này' }, 409);
  }
  if ('tenant_id' in order && order.tenant_id !== undefined) {
    const orderTenant = (order.tenant_id && String(order.tenant_id).trim()) || 'default';
    if (custTenantRaw !== undefined) {
      const normalizedCustTenant = custTenant || 'default';
      if (orderTenant !== normalizedCustTenant) {
        return c.json({ success: false, error: 'Forbidden' }, 403);
      }
    }
    if ((c.env.PILOT_TENANT_ID || custTenantRaw === undefined) && (c.env.PILOT_TENANT_ID || (order.tenant_id && String(order.tenant_id).trim())) && orderTenant !== storeTenant) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
  }

  const orderTotal = Number(order.total_amount ?? order.total ?? 0);

  if (orderTotal < MIN_ORDER_TO_SPEND) {
    return c.json({
      success: false,
      error: `Don toi thieu ${MIN_ORDER_TO_SPEND.toLocaleString('vi-VN')}d de dung vi cashback`,
      min_order: MIN_ORDER_TO_SPEND
    }, 400);
  }

  const maxAllowed = Math.round(orderTotal * 0.5);
  if (amount > maxAllowed) {
    return c.json({ success: false, error: 'Toi da 50% gia tr? don hang', max_allowed: maxAllowed }, 400);
  }

  let wallet: (CashbackWallet & { tenant_id?: string | null }) | null = null;
  try {
    wallet = await db.prepare("SELECT * FROM cashback_wallets WHERE customer_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(cust.id, storeTenant).first<CashbackWallet & { tenant_id?: string | null }>();
  } catch (walletErr) {
    if (storeTenant !== 'default') {
      throw walletErr;
    }
    wallet = await db.prepare('SELECT * FROM cashback_wallets WHERE customer_id = ?').bind(cust.id).first<CashbackWallet & { tenant_id?: string | null }>();
  }
  if (wallet && 'tenant_id' in wallet && wallet.tenant_id !== undefined) {
    const walletTenant = (wallet.tenant_id && String(wallet.tenant_id).trim()) || 'default';
    if (walletTenant !== storeTenant) {
      wallet = null;
    }
  }
  if (!wallet) {
    return c.json({ success: false, error: 'Vi khong ton tai', balance: 0 }, 400);
  }

  const newBalance = wallet.balance - amount;
  if (newBalance < 0) {
    return c.json({ success: false, error: 'So du khong du', balance: wallet.balance }, 400);
  }

  const now = new Date().toISOString();
  const txId = makeCashbackTxId();
  const walletId = wallet.id ?? `wal_${cust.id}`;

  const getChanges = (res: { meta?: { changes?: number }; changes?: number } | undefined): number =>
    res?.meta?.changes ?? (res as unknown as { changes?: number } | undefined)?.changes ?? 0;

  const getCols = async (table: string): Promise<Set<string> | null> => {
    try {
      const stmt = db.prepare(`PRAGMA table_info(${table})`);
      if (typeof stmt.all !== 'function') return null;
      const res = await stmt.all<{ name: string }>();
      return new Set((res.results ?? []).map(c => c.name));
    } catch {
      return null;
    }
  };
  const [orderCols, custCols] = await Promise.all([getCols('orders'), getCols('customers')]);
  const isMockSchema = !orderCols || orderCols.size === 0;
  const orderHasTotalAmount = isMockSchema || orderCols.has('total_amount');
  const orderHasDiscount = isMockSchema || orderCols.has('discount');
  const custHasCashbackBal = !isMockSchema && Boolean(custCols && custCols.has('cashback_balance'));

  const orderSetParts = ['cashback_used = ?'];
  const orderSetBinds: unknown[] = [amount];
  if (orderHasDiscount) {
    orderSetParts.push('discount = COALESCE(discount, 0) + ?');
    orderSetBinds.push(amount);
  }
  if (orderHasTotalAmount) {
    orderSetParts.push(
      'total = MAX(0, COALESCE(total, total_amount, 0) - ?)',
      'total_amount = MAX(0, COALESCE(total, total_amount, 0) - ?)',
    );
    orderSetBinds.push(amount, amount);
  } else {
    orderSetParts.push('total = MAX(0, COALESCE(total, 0) - ?)');
    orderSetBinds.push(amount);
  }

  const orderUpdateStmt = db.prepare(
    `UPDATE orders
       SET ${orderSetParts.join(',\n           ')}
     WHERE id = ?
       AND COALESCE(cashback_used, 0) = 0
       AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       AND LOWER(COALESCE(status, 'pending')) IN ('pending', 'confirmed', 'preparing')
       AND LOWER(COALESCE(payment_status, 'unpaid')) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed')
       AND EXISTS (
         SELECT 1 FROM cashback_wallets
         WHERE customer_id = ?
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           AND balance >= ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM cashback_transactions
         WHERE order_id = ?
           AND type = 'spend'
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       )`
  ).bind(
    ...orderSetBinds,
    order_id,
    storeTenant,
    cust.id,
    storeTenant,
    amount,
    order_id,
    storeTenant,
  );

  const walletUpdateStmt = db.prepare(
    `UPDATE cashback_wallets SET balance = balance - ?, total_spent = total_spent + ?, updated_at = ?
     WHERE customer_id = ?
       AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       AND balance >= ?
       AND EXISTS (
         SELECT 1 FROM orders
         WHERE id = ?
           AND COALESCE(cashback_used, 0) = ?
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM cashback_transactions
         WHERE order_id = ?
           AND type = 'spend'
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       )`
  ).bind(
    amount,
    amount,
    now,
    cust.id,
    storeTenant,
    amount,
    order_id,
    amount,
    storeTenant,
    order_id,
    storeTenant,
  );

  const txInsertStmt = db.prepare(
    `INSERT INTO cashback_transactions (id, wallet_id, customer_id, order_id, type, amount, balance_after, tenant_id, created_at)
     SELECT ?, ?, ?, ?, 'spend', ?, balance, ?, ?
     FROM cashback_wallets
     WHERE customer_id = ?
       AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       AND EXISTS (
         SELECT 1 FROM orders
         WHERE id = ?
           AND COALESCE(cashback_used, 0) = ?
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM cashback_transactions
         WHERE order_id = ?
           AND type = 'spend'
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
       )`
  ).bind(
    txId,
    walletId,
    cust.id,
    order_id,
    amount,
    storeTenant,
    now,
    cust.id,
    storeTenant,
    order_id,
    amount,
    storeTenant,
    order_id,
    storeTenant,
  );

  const stmts: D1PreparedStatement[] = [
    orderUpdateStmt,
    walletUpdateStmt,
    txInsertStmt,
  ];
  if (custHasCashbackBal) {
    stmts.push(
      db.prepare(
        `UPDATE customers
           SET cashback_balance = (
             SELECT balance FROM cashback_wallets
             WHERE customer_id = ?
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
             LIMIT 1
           )
         WHERE id = ?
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           AND EXISTS (
             SELECT 1 FROM cashback_transactions WHERE id = ?
           )`
      ).bind(cust.id, storeTenant, cust.id, storeTenant, txId),
    );
  }

  const buildOrderRollbackSql = () => {
    const parts = ['cashback_used = 0'];
    const binds: unknown[] = [];
    if (orderHasDiscount) {
      parts.push('discount = MAX(0, COALESCE(discount, 0) - ?)');
      binds.push(amount);
    }
    if (orderHasTotalAmount) {
      parts.push(
        'total = COALESCE(total, 0) + ?',
        'total_amount = COALESCE(total_amount, COALESCE(total, 0)) + ?',
      );
      binds.push(amount, amount);
    } else {
      parts.push('total = COALESCE(total, 0) + ?');
      binds.push(amount);
    }
    binds.push(order_id, amount, storeTenant);
    return {
      sql: `UPDATE orders SET ${parts.join(', ')} WHERE id = ? AND COALESCE(cashback_used, 0) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`,
      binds,
    };
  };

  const compensateOrderUpdate = async (): Promise<number> => {
    const { sql, binds } = buildOrderRollbackSql();
    const res = await db.prepare(sql).bind(...binds).run().catch(() => null);
    return getChanges(res as { meta?: { changes?: number }; changes?: number } | undefined);
  };

  const compensateWalletDebit = async (): Promise<void> => {
    await db.prepare(
      "UPDATE cashback_wallets SET balance = balance + ?, total_spent = MAX(0, total_spent - ?), updated_at = ? WHERE customer_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
    ).bind(amount, amount, now, cust.id, storeTenant).run().catch(() => {});
  };

  let orderChanges = 0;
  let walletChanges = 0;
  let txChanges = 0;
  if (typeof db.batch === 'function') {
    try {
      const batchResults = await db.batch(stmts);
      orderChanges = getChanges(batchResults[0] as { meta?: { changes?: number }; changes?: number } | undefined);
      walletChanges = getChanges(batchResults[1] as { meta?: { changes?: number }; changes?: number } | undefined);
      txChanges = getChanges(batchResults[2] as { meta?: { changes?: number }; changes?: number } | undefined);
    } catch (batchErr) {
      // On real D1, db.batch() rolls back atomically so cashback_used is already 0 (no-op).
      // On non-transactional SQLite test wrappers, compensate if order/wallet mutated before ledger insert failed.
      if ((await compensateOrderUpdate()) > 0) {
        await compensateWalletDebit();
      }
      throw batchErr;
    }
  } else {
    const oRes = await orderUpdateStmt.run();
    orderChanges = getChanges(oRes as { meta?: { changes?: number }; changes?: number } | undefined);
    if (orderChanges === 0) {
      return c.json({ success: false, error: 'Ví đã được dùng cho đơn này hoặc đơn không hợp lệ' }, 409);
    }
    const wRes = await walletUpdateStmt.run();
    walletChanges = getChanges(wRes as { meta?: { changes?: number }; changes?: number } | undefined);
    if (walletChanges === 0) {
      // Wallet debit failed: revert the order update so the customer never gets a free discount.
      await compensateOrderUpdate();
      return c.json({ success: false, error: 'So du khong du (race condition)', balance: wallet.balance }, 400);
    }
    try {
      const tRes = await txInsertStmt.run();
      txChanges = getChanges(tRes as { meta?: { changes?: number }; changes?: number } | undefined);
    } catch (txErr) {
      await compensateOrderUpdate();
      await compensateWalletDebit();
      throw txErr;
    }
    if (stmts[3]) {
      await stmts[3].run().catch(() => {});
    }
  }

  if (orderChanges !== 1 || walletChanges !== 1 || txChanges !== 1) {
    // Compensate any partial commit (e.g. order updated while wallet/ledger matched 0 rows).
    if (orderChanges > 0) {
      await compensateOrderUpdate();
    }
    if (walletChanges > 0) {
      await compensateWalletDebit();
    }
    if (orderChanges === 0) {
      return c.json({ success: false, error: 'Ví đã được dùng cho đơn này hoặc đơn không hợp lệ' }, 409);
    }
    return c.json({ success: false, error: 'So du khong du (race condition)', balance: wallet.balance }, 400);
  }
  try {
    await db.prepare(
      'INSERT INTO loyalty_audit_log (customer_id, action, amount_vnd, order_id, metadata, tenant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(cust.id, 'cashback_spend', amount, order_id, JSON.stringify({ order_total: orderTotal }), storeTenant, now).run();
  } catch {
    if (storeTenant === 'default') {
      try {
        await db.prepare(
          'INSERT INTO loyalty_audit_log (customer_id, action, amount_vnd, order_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(cust.id, 'cashback_spend', amount, order_id, JSON.stringify({ order_total: orderTotal }), now).run();
      } catch {
        // loyalty_audit_log table is optional in canonical D1 schema
      }
    }
  }

  let updatedWallet: { balance: number } | null = null;
  try {
    updatedWallet = await db.prepare("SELECT balance FROM cashback_wallets WHERE customer_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(cust.id, storeTenant).first<{ balance: number }>();
  } catch {
    if (storeTenant === 'default') {
      updatedWallet = await db.prepare('SELECT balance FROM cashback_wallets WHERE customer_id = ?').bind(cust.id).first<{ balance: number }>();
    }
  }
  const updatedOrderTotal = Math.max(0, orderTotal - amount);
  return c.json({
    success: true,
    data: {
      amount_spent: amount,
      new_balance: updatedWallet?.balance || 0,
      order_total: updatedOrderTotal,
    },
  });
}
