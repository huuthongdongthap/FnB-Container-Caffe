/**
 * ERPNext CRM Routes — /api/erpnext
 * CRM lead creation, customer notes, tags.
 */

import { createErpnextCrmClientWithKv, CrmUpdateData } from '../clients/erpnext-crm-client';
import { ErpnextClient } from '../clients/erpnext-client';
import { verifyJWT, getAuthToken, cookieWriteBlockReason } from '../lib/jwt';
import { validateStaffSession, staffSessionErrorResponse, type StaffSession } from '../lib/staff-session';
import { erpnextConfigureSchema, erpnextLeadSchema, erpnextTagSchema, customerUpdateSchema, zodErrorResponseRaw } from '../lib/validators';
import { encryptTenantSecret } from '../lib/tenant-secrets';
import { createLogger } from '../middleware/logger';

const log = createLogger({ route: 'erpnext' });

interface Env {
	AURA_DB?: D1Database;
	AUTH_KV?: import('@cloudflare/workers-types').KVNamespace;
	ERPNEXT_URL?: string;
	ERPNEXT_API_KEY?: string;
	ERPNEXT_API_SECRET?: string;
	JWT_SECRET?: string;
}

const ERPNEXT_CONFIG_ADMIN_ROLES = ['owner', 'manager', 'supervisor', 'admin'];
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const jsonResp = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

function erpnextKvKeys(tenantId: string): { url: string; key: string; secret: string } {
	const effective = tenantId && tenantId !== '*' ? tenantId : 'default';
	if (effective === 'default') {
		return { url: 'erpnext:api_url', key: 'erpnext:api_key', secret: 'erpnext:api_secret' };
	}
	return { url: `erpnext:${effective}:api_url`, key: `erpnext:${effective}:api_key`, secret: `erpnext:${effective}:api_secret` };
}

async function verifyErpnextAdminRole(
	request: Request,
	env: Env,
	resolvedTenantId?: string,
): Promise<{ ok: true; tenantId: string } | { ok: false; response: Response }> {
	const blocked = cookieWriteBlockReason(request.method, request);
	if (blocked) {
		return { ok: false, response: jsonResp({ success: false, error: blocked }, 403) };
	}
	const token = getAuthToken(request);
	if (!token || !env.JWT_SECRET) {
		return { ok: false, response: jsonResp({ success: false, error: 'Unauthorized' }, 401) };
	}
	const revoked = typeof env.AUTH_KV?.get === 'function' ? await env.AUTH_KV.get(`revoked:${token}`) : null;
	if (revoked) {
		return { ok: false, response: jsonResp({ success: false, error: 'Token đã bị thu hồi' }, 401) };
	}
	const payload = await verifyJWT(token, env.JWT_SECRET);
	const normalizedRole = typeof payload?.role === 'string' ? payload.role.trim().toLowerCase() : '';
	if (!payload || !ERPNEXT_CONFIG_ADMIN_ROLES.includes(normalizedRole)) {
		return { ok: false, response: jsonResp({ success: false, error: 'Không đủ quyền truy cập' }, 403) };
	}
	if (env.AURA_DB && (payload as Partial<StaffSession>).authVersion !== undefined) {
		try {
			await validateStaffSession(env.AURA_DB, payload as Partial<StaffSession>);
		} catch (err) {
			const sessionResp = staffSessionErrorResponse(err);
			if (sessionResp) return { ok: false, response: sessionResp };
			return { ok: false, response: jsonResp({ success: false, error: 'Unauthorized' }, 401) };
		}
	}
	const claimTenant = (payload as unknown as { tenant_id?: string; tenantId?: string }).tenant_id
		|| (payload as unknown as { tenantId?: string }).tenantId
		|| 'default';
	const effectiveTenant = resolvedTenantId && resolvedTenantId !== '*' ? resolvedTenantId : (claimTenant === '*' ? 'default' : claimTenant);
	return { ok: true, tenantId: effectiveTenant };
}

export async function handleErpnextRequest(request: Request, env: Env, resolvedTenantId?: string): Promise<Response> {
	const url = new URL(request.url);
	const path = url.pathname.replace('/api/erpnext', '');
	const method = request.method;
	const rawHeaderTenant = (request.headers.get('X-Tenant-ID') || request.headers.get('x-tenant-id') || '').trim();
	const activeTenant = resolvedTenantId && resolvedTenantId !== '*'
		? resolvedTenantId
		: (rawHeaderTenant && rawHeaderTenant !== '*' ? rawHeaderTenant : 'default');

	try {
		if (method === 'GET' && path === '/configure') {
			const authCheck = await verifyErpnextAdminRole(request, env, resolvedTenantId);
			if (!authCheck.ok) return authCheck.response;
			const cfgTenant = authCheck.tenantId;
			const keys = erpnextKvKeys(cfgTenant);
			let cfgUrl = cfgTenant === 'default' ? env.ERPNEXT_URL : undefined;
			let apiKey = cfgTenant === 'default' ? env.ERPNEXT_API_KEY : undefined;
			let apiSecret = cfgTenant === 'default' ? env.ERPNEXT_API_SECRET : undefined;
			if (env.AUTH_KV) {
				const [kvUrl, kvKey, kvSecret] = await Promise.all([
					env.AUTH_KV.get(keys.url),
					env.AUTH_KV.get(keys.key),
					env.AUTH_KV.get(keys.secret),
				]);
				if (kvUrl) cfgUrl = kvUrl;
				if (kvKey) apiKey = kvKey;
				if (kvSecret) apiSecret = kvSecret;
			}
			return jsonResp({
				success: true,
				configured: !!(cfgUrl && apiKey && apiSecret),
				url: cfgUrl ? cfgUrl.replace(/./g, (c, i) => {
					const slashIdx = cfgUrl.indexOf('/', 8);
					const end = slashIdx !== -1 ? slashIdx : cfgUrl.length;
					return i > 8 && i < end ? '*' : c;
				}) : null,
				key_set: !!apiKey,
				secret_set: !!apiSecret,
				source: env.AUTH_KV ? 'kv' : 'env'
			});
		}

		if (method === 'POST' && path === '/configure') {
			const authCheck = await verifyErpnextAdminRole(request, env, resolvedTenantId);
			if (!authCheck.ok) return authCheck.response;
			if (!env.AUTH_KV) return jsonResp({ success: false, error: 'KV namespace not configured' }, 500);
			const confParsed = erpnextConfigureSchema.safeParse(await request.json());
			if (!confParsed.success) return zodErrorResponseRaw(confParsed.error);
			const keys = erpnextKvKeys(authCheck.tenantId);
			const masterKey =
				(env as unknown as Record<string, string | undefined>).TENANT_SECRETS_KEY ||
				env.JWT_SECRET;
			if (!masterKey) {
				return jsonResp({ success: false, error: 'Encryption key not configured' }, 500);
			}
			const encKey = await encryptTenantSecret(confParsed.data.api_key, masterKey, undefined, authCheck.tenantId);
			const encSecret = await encryptTenantSecret(confParsed.data.api_secret, masterKey, undefined, authCheck.tenantId);
			await env.AUTH_KV.put(keys.url, confParsed.data.url);
			await env.AUTH_KV.put(keys.key, encKey);
			await env.AUTH_KV.put(keys.secret, encSecret);
			try {
				const testClient = new ErpnextClient({ url: confParsed.data.url, apiKey: confParsed.data.api_key, apiSecret: confParsed.data.api_secret });
				await testClient.list('Customer', { limit: 1 });
				return jsonResp({ success: true, message: 'ERPNext configured and connection verified', connection_ok: true });
			} catch {
				return jsonResp({ success: true, message: 'ERPNext configured but connection test failed — check credentials', connection_ok: false });
			}
		}

		if (method === 'DELETE' && path === '/configure') {
			const authCheck = await verifyErpnextAdminRole(request, env, resolvedTenantId);
			if (!authCheck.ok) return authCheck.response;
			if (env.AUTH_KV) {
				const keys = erpnextKvKeys(authCheck.tenantId);
				await env.AUTH_KV.delete(keys.url);
				await env.AUTH_KV.delete(keys.key);
				await env.AUTH_KV.delete(keys.secret);
			}
			return jsonResp({ success: true, message: 'ERPNext credentials cleared' });
		}

		const isNonDefaultTenant = Boolean(activeTenant && activeTenant !== 'default' && activeTenant !== '*');
		const envForKv = isNonDefaultTenant
			? { ...env, ERPNEXT_URL: undefined, ERPNEXT_API_KEY: undefined, ERPNEXT_API_SECRET: undefined }
			: env;
		const client = await createErpnextCrmClientWithKv(envForKv, activeTenant);
		if (!client) return jsonResp({ success: false, error: 'ERPNext not configured' }, 503);

		const checkLocalCustomerOwnership = async (customerId: string): Promise<boolean> => {
			const db = env.AURA_DB ?? (env as { DB?: D1Database }).DB;
			if (!db || activeTenant === '*') return true;
			const scopedTenant = activeTenant.trim() || 'default';
			try {
				let row: Record<string, unknown> | null = null;
				try {
					row = await db.prepare(
						"SELECT id, tenant_id FROM customers WHERE (id = ? OR erpnext_id = ? OR email = ? OR phone = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
					).bind(customerId, customerId, customerId, customerId, scopedTenant).first<Record<string, unknown>>();
				} catch {
					row = await db.prepare(
						"SELECT id, tenant_id FROM customers WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
					).bind(customerId, scopedTenant).first<Record<string, unknown>>();
				}
				if (!row) return false;
				if ('tenant_id' in row && row.tenant_id !== undefined) {
					const rowTenant = typeof row.tenant_id === 'string' && row.tenant_id.trim() ? row.tenant_id.trim() : 'default';
					return rowTenant === scopedTenant;
				}
				return scopedTenant === 'default';
			} catch {
				return false;
			}
		};

		if (method === 'POST' && path === '/lead') {
			const leadParsed = erpnextLeadSchema.safeParse(await request.json());
			if (!leadParsed.success) return zodErrorResponseRaw(leadParsed.error);
			const result = await client.createLead(leadParsed.data);
			return jsonResp({ success: true, data: result }, 201);
		}

		if (method === 'GET' && path.startsWith('/customer/')) {
			const customerId = path.replace('/customer/', '');
			if (!(await checkLocalCustomerOwnership(customerId))) {
				return jsonResp({ success: false, error: 'Customer not found' }, 404);
			}
			const info = await client.getCustomerInfo(customerId);
			return jsonResp({ success: true, data: info });
		}

		if (method === 'POST' && path.endsWith('/tag')) {
			const customerId = path.replace('/customer/', '').replace('/tag', '');
			if (!(await checkLocalCustomerOwnership(customerId))) {
				return jsonResp({ success: false, error: 'Customer not found' }, 404);
			}
			const tagParsed = erpnextTagSchema.safeParse(await request.json());
			if (!tagParsed.success) return zodErrorResponseRaw(tagParsed.error);
			await client.addTag(customerId, tagParsed.data.tag);
			return jsonResp({ success: true });
		}

		if (method === 'DELETE' && path.endsWith('/tag')) {
			const customerId = path.replace('/customer/', '').replace('/tag', '');
			if (!(await checkLocalCustomerOwnership(customerId))) {
				return jsonResp({ success: false, error: 'Customer not found' }, 404);
			}
			const tagParsed = erpnextTagSchema.safeParse(await request.json());
			if (!tagParsed.success) return zodErrorResponseRaw(tagParsed.error);
			await client.removeTag(customerId, tagParsed.data.tag);
			return jsonResp({ success: true });
		}

		if (method === 'PUT' && path.startsWith('/customer/')) {
			const customerId = path.replace('/customer/', '');
			if (!(await checkLocalCustomerOwnership(customerId))) {
				return jsonResp({ success: false, error: 'Customer not found' }, 404);
			}
			const putParsed = customerUpdateSchema.safeParse(await request.json());
			if (!putParsed.success) return zodErrorResponseRaw(putParsed.error);
			await client.updateCustomer(customerId, putParsed.data as CrmUpdateData);
			return jsonResp({ success: true });
		}

		return jsonResp({ success: false, error: 'Not found' }, 404);
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		log.error('erpnext_request_failed', { error: msg });
		return jsonResp({ success: false, error: 'Internal integration error' }, 500);
	}
}
