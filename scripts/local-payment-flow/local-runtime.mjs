import { createRequire, builtinModules } from 'node:module';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pbkdf2Sync, createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(import.meta.dirname, '../..');
// Each verification plan needs its own evidence directory so two plans running
// the same harness never overwrite each other's results. Override with
// LOCAL_FLOW_VERIFICATION_DIR (absolute or repo-relative) when a new plan reuses
// this harness; the default keeps the original payment/KDS plan's location.
export const verificationDir = () => process.env.LOCAL_FLOW_VERIFICATION_DIR
    ? path.resolve(ROOT, process.env.LOCAL_FLOW_VERIFICATION_DIR)
    : path.join(ROOT, 'plans/261020-1225-payment-kds-remediation/verification');
// Reuse an installed stable runtime; never install dependencies or select an alpha implicitly.
const runtimeCandidates = [
    ...(process.env.MINIFLARE_RUNTIME_PATH ? [process.env.MINIFLARE_RUNTIME_PATH] : []),
    path.join(ROOT, 'node_modules/miniflare'),
    path.join(ROOT, 'worker/node_modules/miniflare'),
    path.join(ROOT, 'worker/node_modules/wrangler/node_modules/miniflare'),
    path.join(path.dirname(ROOT), 'PTP Tech/platform/node_modules/miniflare'),
    path.join(path.dirname(ROOT), 'sophia-ai-factory/node_modules/wrangler/node_modules/miniflare'),
    path.join(homedir(), 'projects/PTP Tech/platform/node_modules/miniflare'),
    path.join(homedir(), 'projects/algo-trader/node_modules/miniflare'),
];
for (const parent of [ROOT, path.dirname(ROOT)]) {
    const store = path.join(parent, 'node_modules/.pnpm');
    if (existsSync(store)) {for (const name of readdirSync(store).filter(name => /^miniflare@4\./.test(name)).sort().reverse()) {
        runtimeCandidates.push(path.join(store, name, 'node_modules/miniflare'));
    }}
}
const runtimePath = runtimeCandidates.find(candidate => {
    try { return /^4\./.test(require(path.join(candidate, 'package.json')).version); } catch { return false; }
});
if (!runtimePath) {throw new Error('An installed stable Miniflare 4 runtime is required for offline flow tests');}
const { Miniflare, Log, LogLevel } = require(runtimePath);
const runtimeRequire = createRequire(path.join(runtimePath, 'package.json'));
export const runtimeVersions = {
    miniflare: require(path.join(runtimePath, 'package.json')).version,
    workerd: runtimeRequire('workerd/package.json').version,
};
const { build } = (() => {
    try { return require('esbuild'); } catch { return runtimeRequire('esbuild'); }
})();
export const REVIEW_PASSWORD = 'Local-review-only-123!';
export const CHECKSUM = 'local-review-checksum-not-a-real-secret';

export async function createLocalRuntime() {
    const scratch = await mkdtemp(path.join(tmpdir(), 'aura-local-review-'));
    const bundle = path.join(scratch, 'worker.mjs');
    // Fixture endpoints exist only in this temporary local bundle, never in product source.
    const entry = `
    import worker, { OrderBroadcaster } from ${JSON.stringify(path.join(ROOT, 'worker/src/index.ts'))};
    export { OrderBroadcaster };
    export default { ...worker, async fetch(request, env, ctx) {
      const pathname = new URL(request.url).pathname;
      if (pathname.startsWith('/__local_review/') && request.headers.get('x-local-review') === 'fixture-only') {
        try {
          const body = await request.json();
          if (pathname.endsWith('/kv-delete')) { await env.AUTH_KV.delete(body.key); return Response.json({ok:true}); }
          if (pathname.endsWith('/kv')) { await env.AUTH_KV.put(body.key, body.value); return Response.json({ok:true}); }
          if (body.op === 'batch') return Response.json(await env.AURA_DB.batch(body.statements.map(sql => env.AURA_DB.prepare(sql))));
          const statement = env.AURA_DB.prepare(body.sql).bind(...(body.binds || []));
          return Response.json(await statement[body.op]());
        } catch (error) { return Response.json({error:String(error)}, {status:500}); }
      }
      return worker.fetch(request, env, ctx);
    } };
  `;
    await build({
        absWorkingDir: ROOT,
        stdin: { contents: entry, sourcefile: 'local-review-entry.ts', resolveDir: ROOT, loader: 'ts' },
        tsconfig: 'worker/tsconfig.json',
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'es2022',
        conditions: ['workerd', 'worker', 'browser'],
        plugins: [{ name: 'local-review-node-compat', setup(builder) {
            builder.onResolve({ filter: /^(node:)?[a-z][a-z0-9_/-]*$/ }, args => {
                const name = args.path.replace(/^node:/, '');
                if (['os', 'fs', 'fs/promises', 'tty', 'http', 'https', 'net', 'tls'].includes(name)) {
                    try { return { path: require.resolve(`unenv/node/${name}`) }; }
                    catch { return { path: runtimeRequire.resolve(`unenv/node/${name}`) }; }
                }
                if (builtinModules.includes(name)) {return { path: `node:${name}`, external: true };}
            });
        } }],
        external: ['cloudflare:*'],
        outfile: bundle,
        logLevel: 'warning',
    });
    const bundled = await readFile(bundle, 'utf8');
    const required = [...new Set([...bundled.matchAll(/__require\("([^"]+)"\)/g)].map(m => m[1]))];
    const imports = required.map((specifier, i) => `import * as b${i} from ${JSON.stringify(specifier.startsWith('node:') ? specifier : `node:${specifier}`)};`);
    const cases = required.map((specifier, i) => `case ${JSON.stringify(specifier)}: return b${i}.default ?? Object.assign({}, b${i});`);
    await writeFile(bundle, `${imports.join('\n')}\nconst require=(s)=>{switch(s){${cases.join('')}default:throw new Error('Blocked dynamic module: '+s)}};\n${bundled}`);

    const providerRequests = [];
    const deniedNetwork = [];
    let providerDelayMs = 0;
    const providerLinks = new Map();
    const envelope = data => ({ code: '00', desc: 'local provider fixture', data,
        signature: createHmac('sha256', CHECKSUM).update(Object.keys(data).sort().map(key => `${key}=${Array.isArray(data[key]) ? JSON.stringify(data[key]) : data[key] ?? ''}`).join('&')).digest('hex') });
    const options = {
        modules: true,
        rootPath: scratch,
        modulesRoot: scratch,
        scriptPath: bundle,
        compatibilityDate: '2025-01-01',
        compatibilityFlags: ['nodejs_compat'],
        host: '127.0.0.1',
        port: 8797,
        cf: false,
        log: new Log(LogLevel.ERROR),
        d1Databases: { AURA_DB: 'review-db' },
        kvNamespaces: { AUTH_KV: 'review-kv' },
        durableObjects: { ORDER_BROADCASTER: 'OrderBroadcaster' },
        bindings: {
            ENVIRONMENT: 'development',
            JWT_SECRET: 'local-review-jwt-not-a-real-secret',
            PAYOS_CLIENT_ID: 'local-review-client',
            PAYOS_API_KEY: 'local-review-api-key',
            PAYOS_CHECKSUM_KEY: CHECKSUM,
            FE_BASE_URL: 'http://127.0.0.1:5197',
            CORS_ORIGIN: 'http://127.0.0.1:5197',
        },
        outboundService: async (request) => {
            const url = new URL(request.url);
            if (url.hostname === 'api-merchant.payos.vn' && url.pathname === '/v2/payment-requests' && request.method === 'POST') {
                const payload = await request.json();
                providerRequests.push({ kind: 'create', ...payload });
                const data = { orderCode: payload.orderCode, amount: payload.amount, status: 'PENDING',
                    checkoutUrl: `https://pay.payos.vn/web/local-${payload.orderCode}`,
                    paymentLinkId: `local-${payload.orderCode}`, qrCode: 'local-fixture' };
                providerLinks.set(String(payload.orderCode), data);
                if (providerDelayMs) {await new Promise(resolve => setTimeout(resolve, providerDelayMs));}
                return Response.json(envelope(data));
            }
            if (url.hostname === 'api-merchant.payos.vn' && /^\/v2\/payment-requests\/\d+$/.test(url.pathname) && request.method === 'GET') {
                const code = url.pathname.split('/').at(-1);
                providerRequests.push({ kind: 'lookup', orderCode: code });
                const data = providerLinks.get(code);
                return data ? Response.json(envelope({ id: data.paymentLinkId, orderCode: data.orderCode,
                    amount: data.amount, status: data.status, transactions: [] })) : Response.json({ code: 'not-found' }, { status: 404 });
            }
            if (url.hostname === 'api-merchant.payos.vn' && /\/v2\/payment-requests\/[^/]+\/refund$/.test(url.pathname) && request.method === 'POST') {
                providerRequests.push({ kind: 'refund', ...await request.json() });
                return Response.json({ code: '00', data: { id: 'local-refund' } });
            }
            deniedNetwork.push({ method: request.method, host: url.hostname, path: url.pathname });
            return new Response('External network blocked by local review harness', { status: 502 });
        },
    };
    const mf = new Miniflare(options);
    try {
        const url = (await mf.ready).origin;
        const fixtureCall = async (route, body) => {
            const response = await fetch(`${url}/__local_review/${route}`, {
                method: 'POST', headers: { 'content-type': 'application/json', Connection: 'close', 'x-local-review': 'fixture-only' },
                body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
            });
            const result = await response.json();
            if (!response.ok) {throw new Error(JSON.stringify(result));}
            return result;
        };
        const db = {
            prepare(sql) { let binds = []; const statement = {
                bind(...values) { binds = values; return statement; },
                run: () => fixtureCall('db', { op: 'run', sql, binds }),
                first: () => fixtureCall('db', { op: 'first', sql, binds }),
                all: () => fixtureCall('db', { op: 'all', sql, binds }),
            }; return statement; },
            exec(sql) {
                let buffer = '', trigger = false; const statements = [];
                for (const line of sql.split('\n')) {
                    if (line.trim().startsWith('--') || !line.trim()) {continue;}
                    buffer += `${line}\n`;
                    if (/^CREATE TRIGGER/i.test(line.trim())) {trigger = true;}
                    if (line.trim().endsWith(';') && (!trigger || /^END;$/i.test(line.trim()))) {
                        statements.push(buffer); buffer = ''; trigger = false;
                    }
                }
                if (buffer.trim()) {statements.push(buffer);}
                return fixtureCall('db', { op: 'batch', statements });
            },
        };
        const kv = {
            put: (key, value) => fixtureCall('kv', { key, value }),
            delete: (key) => fixtureCall('kv-delete', { key }),
        };
        await db.exec(await readFile(path.join(ROOT, 'worker/schema.sql'), 'utf8'));
        await db.prepare('INSERT INTO categories (id,name,slug) VALUES (?,?,?)').bind('review-category', 'Review Coffee', 'review-coffee').run();
        await db.prepare('INSERT INTO products (id,category_id,name,slug,price) VALUES (?,?,?,?,?)').bind('review-coffee', 'review-category', 'Cà phê kiểm thử local', 'review-coffee-product', 20000).run();
        await db.prepare('INSERT INTO menu_items (id,category,name,price,tags) VALUES (?,?,?,?,?)').bind('review-coffee', 'traditional-coffee', 'Cà phê kiểm thử local', 20000, '["Iced/Hot"]').run();
        await db.prepare('INSERT INTO categories (id,name,slug,tenant_id) VALUES (?,?,?,?)').bind('review-category-a', 'Review Coffee Cafe A', 'review-coffee-a', 'cafe-a').run();
        await db.prepare('INSERT INTO products (id,category_id,name,slug,price,tenant_id) VALUES (?,?,?,?,?,?)').bind('review-coffee-a', 'review-category-a', 'Cà phê kiểm thử cafe-a', 'review-coffee-product-a', 20000, 'cafe-a').run();
        await db.prepare('INSERT INTO menu_items (id,category,name,price,tags,tenant_id) VALUES (?,?,?,?,?,?)').bind('review-coffee-a', 'traditional-coffee', 'Cà phê kiểm thử cafe-a', 20000, '["Iced/Hot"]', 'cafe-a').run();
        const menuSeedItems = [
            ['tc001', 'cat_trad_coffee', 'traditional-coffee', 'Cà phê sữa đá', 'ca-phe-sua-da', 20000, '["Iced/Hot"]'],
            ['tc007', 'cat_trad_coffee', 'traditional-coffee', 'Matcha latte đá', 'matcha-latte-da', 30000, '["Iced"]'],
            ['te001', 'cat_tea', 'tea', 'Lipton chanh/ tắc đá/nóng', 'lipton-chanh-tac', 25000, '["Iced/Hot"]'],
            ['te005', 'cat_tea', 'tea', 'Trà đào', 'tra-dao', 30000, '["Iced"]'],
            ['bt001', 'cat_bottled', 'bottled', 'Nước suối', 'nuoc-suoi', 10000, '["Bottled"]'],
            ['bt002', 'cat_bottled', 'bottled', 'Sting/ Coca/ Pepsi/ 7 UP/ Ô long', 'nuoc-ngot-dong-chai', 15000, '["Bottled"]'],
        ];
        for (const [catId, catName, catSlug] of [
            ['cat_trad_coffee', 'Cà Phê Truyền Thống', 'traditional-coffee'],
            ['cat_tea', 'Trà Trái Cây & Thảo Mộc', 'tea'],
            ['cat_bottled', 'Đồ Uống Đóng Chai', 'bottled'],
        ]) {
            await db.prepare('INSERT OR IGNORE INTO categories (id,name,slug) VALUES (?,?,?)').bind(catId, catName, catSlug).run();
        }
        for (const [id, catId, catSlug, name, slug, price, tags] of menuSeedItems) {
            await db.prepare('INSERT OR REPLACE INTO products (id,category_id,name,slug,price,tags,is_available) VALUES (?,?,?,?,?,?,1)').bind(id, catId, name, slug, price, tags).run();
            await db.prepare('INSERT OR REPLACE INTO menu_items (id,category,name,price,tags,available) VALUES (?,?,?,?,?,1)').bind(id, catSlug, name, price, tags).run();
        }
        for (const tableNum of [5, 8]) {
            await db.prepare('INSERT OR IGNORE INTO cafe_tables (id,table_number,name,capacity,zone,status) VALUES (?,?,?,?,?,?)')
                .bind(tableNum, String(tableNum), `Bàn ${tableNum}`, 4, 'Indoor', 'Available').run();
        }
        await db.exec(await readFile(path.join(ROOT, 'worker/db/migrations/20261029_05_catalog_modifiers_kds_stations_and_table_cutover.sql'), 'utf8'));
        await db.prepare('INSERT OR IGNORE INTO product_modifier_groups (product_id,group_id,sort_order) VALUES (?,?,1)').bind('review-coffee', 'mg_sweetness').run();
        await db.prepare('INSERT OR IGNORE INTO product_modifier_groups (product_id,group_id,sort_order) VALUES (?,?,2)').bind('review-coffee', 'mg_ice').run();
        const identities = [
            ['staff-default', 'staff', 'default'],
            ['cashier-default', 'cashier', 'default'],
            ['kitchen-default', 'kitchen', 'default'],
            ['supervisor-default', 'supervisor', 'default'],
            ['shipper-default', 'shipper', 'default'],
            ['staff-a', 'staff', 'cafe-a'],
            ['cashier-a', 'cashier', 'cafe-a'],
        ];
        const salt = 'aabbccddeeff00112233445566778899';
        const password = `pbkdf2$100000$${salt}$${pbkdf2Sync(REVIEW_PASSWORD, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex')}`;
        for (const [id, role, tenantId] of identities) {
            await db.prepare('INSERT INTO users (id,name,role,tenant_id) VALUES (?,?,?,?)').bind(id, id, role, tenantId).run();
            await kv.put(`user:${id}@local-review.test`, JSON.stringify({ id, email: `${id}@local-review.test`, name: id, role, password }));
        }
        const pinSalt = Buffer.from('1122334455667788', 'hex');
        const pinHash = `pin$pbkdf2$100000$${pinSalt.toString('base64')}$${pbkdf2Sync('1234', pinSalt, 100000, 32, 'sha256').toString('base64')}`;
        await db.prepare('INSERT INTO staff_devices (id,staff_id,device_name,device_token,pin_hash,role) VALUES (?,?,?,?,?,?)')
            .bind('dev-staff-1', 'staff-default', 'Staff Pad', 'audit-device-staff', pinHash, 'staff').run();
        await db.prepare('INSERT INTO staff_devices (id,staff_id,device_name,device_token,pin_hash,role) VALUES (?,?,?,?,?,?)')
            .bind('dev-sup-1', 'supervisor-default', 'Supervisor Pad', 'audit-device-supervisor', pinHash, 'supervisor').run();
        await db.prepare('INSERT INTO customers (id,email,name,phone,loyalty_points,loyalty_tier,tenant_id) VALUES (?,?,?,?,?,?,?)')
            .bind('cust-review-1', 'customer-default@local-review.test', 'Khách Kiểm Thử', '0908887776', 120, 'silver', 'default').run();
        // Fresh ephemeral in-memory fixture DB only; never auto-seed production readiness.
        await db.prepare('INSERT INTO refund_tenant_readiness (tenant_id, reconciled_at, reconciled_by, evidence) VALUES (?,?,?,?)')
            .bind('default', new Date().toISOString(), 'local-test', 'fresh empty in-memory fixture').run();
        await kv.put('user:customer-default@local-review.test', JSON.stringify({
            id: 'cust-review-1', email: 'customer-default@local-review.test', name: 'Khách Kiểm Thử', role: 'customer', password,
        }));
        return { mf, url, db, kv, scratch, providerRequests, deniedNetwork,
            setProviderDelay: ms => { providerDelayMs = ms; }, close: () => mf.dispose() };
    } catch (error) {
        await mf.dispose();
        throw error;
    }
}
