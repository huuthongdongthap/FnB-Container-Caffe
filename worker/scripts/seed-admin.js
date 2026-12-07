/**
 * Seed Admin Script
 * Run via: node worker/scripts/seed-admin.js [--apply]
 *
 * Required env vars:
 *   ADMIN_EMAIL, ADMIN_PASSWORD, KV_NAMESPACE_ID
 * Optional env vars:
 *   TENANT_ID (default: 'default'), D1_DB_NAME (default: 'fnb-caffe-db'), D1_MODE ('--remote' | '--local', default: '--local')
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function hashPasswordPbkdf2(password) {
    const salt = crypto.randomBytes(16);
    const derived = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
    return `pbkdf2$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function sqlEscape(value) {
    return String(value).replace(/'/g, '\'\'');
}

async function main() {
    const apply = process.argv.includes('--apply');
    const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD || '';
    const kvNamespaceId = (process.env.KV_NAMESPACE_ID || '').trim();
    const tenantId = (process.env.TENANT_ID || 'default').trim();
    const dbName = (process.env.D1_DB_NAME || 'fnb-caffe-db').trim();
    const d1Mode = process.env.D1_MODE === '--remote' ? '--remote' : '--local';

    if (!email || !password || !kvNamespaceId) {
        console.error('ERROR: Set ADMIN_EMAIL, ADMIN_PASSWORD, KV_NAMESPACE_ID env vars first.');
        console.error('Example:');
        console.error('  ADMIN_EMAIL=admin@auraspace.vn ADMIN_PASSWORD=YourSecurePass123! KV_NAMESPACE_ID=abc123 node worker/scripts/seed-admin.js [--apply]');
        process.exit(1);
    }

    const workerDir = path.resolve(__dirname, '..');
    const wranglerConfig = path.join(workerDir, 'wrangler.toml');
    const now = new Date().toISOString();
    const passwordHash = hashPasswordPbkdf2(password);
    const userId = 'USR_OWNER_001';

    const adminUser = {
        id: userId,
        tenant_id: tenantId,
        email,
        name: 'AURA Owner',
        phone: '',
        password_hash: passwordHash,
        role: 'owner',
        created_at: now,
        updated_at: now,
    };

    console.log('AURA · CAFE — Seed Admin Account');
    console.log(`Email:  ${email}`);
    console.log(`Tenant: ${tenantId}`);
    console.log('Role:   owner');
    console.log(`Mode:   ${apply ? `APPLY (${d1Mode})` : 'DRY-RUN (pass --apply to execute)'}`);

    if (!apply) {
        console.log('Dry-run complete. Re-run with --apply to write to AUTH_KV and D1.');
        return;
    }

    execFileSync(
        'npx',
        [
            '--no-install',
            'wrangler',
            'kv',
            'key',
            'put',
            '--config',
            wranglerConfig,
            '--namespace-id',
            kvNamespaceId,
            `user:${email}`,
            JSON.stringify(adminUser),
        ],
        { cwd: workerDir, stdio: 'inherit' }
    );

    const sql = [
        'INSERT OR REPLACE INTO users (id, tenant_id, email, name, password_hash, role, created_at, updated_at)',
        `VALUES ('${sqlEscape(userId)}', '${sqlEscape(tenantId)}', '${sqlEscape(email)}', 'AURA Owner', '${sqlEscape(passwordHash)}', 'owner', '${sqlEscape(now)}', '${sqlEscape(now)}');`,
        'INSERT OR REPLACE INTO staff_login_identities (id, tenant_id, user_id, email, role, created_at, updated_at)',
        `VALUES ('SLI_OWNER_001', '${sqlEscape(tenantId)}', '${sqlEscape(userId)}', '${sqlEscape(email)}', 'owner', '${sqlEscape(now)}', '${sqlEscape(now)}');`,
    ].join(' ');

    execFileSync(
        'npx',
        [
            '--no-install',
            'wrangler',
            'd1',
            'execute',
            dbName,
            d1Mode,
            '--config',
            wranglerConfig,
            '--command',
            sql,
        ],
        { cwd: workerDir, stdio: 'inherit' }
    );

    console.log('Admin account seeded into AUTH_KV and D1 successfully.');
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
});
