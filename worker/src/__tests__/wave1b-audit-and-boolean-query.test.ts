import { describe, it, expect, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import {
  redactSensitiveData,
  redactSensitiveValue,
  writeCanonicalAuditLog,
} from '@aura/domain-audit';
import { AuditLogger } from '../lib/audit-logger';
import { QueryBooleanSchema } from '../schemas/common';
import { summarySchema } from '../routes/analytics-handlers/helpers';
import { CategoryRoutes } from '../../../packages/domain/catalog/schemas/categories';
import { AuthRoutes } from '../schemas/auth';
import { CronRoutes } from '../schemas/cron/routes';
import { supplierRoutes } from '../schemas/inventory/suppliers';

function createMockDb() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn((...params: unknown[]) => ({
        run: vi.fn(async () => {
          calls.push({ sql, params });
          return { success: true, meta: {} };
        }),
      })),
    })),
  } as unknown as D1Database;
  return { db, calls };
}

describe('audit-redaction-policy', () => {
  it('redacts embedded JWTs and PANs inside strings and JSON', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.abc123signatureXYZ';
    const embedded = `Authorization header: Bearer ${jwt} for user`;
    expect(redactSensitiveValue(embedded)).toBe(
      'Authorization header: Bearer [JWT_REDACTED] for user'
    );

    const cardMsg = 'Paid with card 4111-1111-1111-4242 at POS';
    expect(redactSensitiveValue(cardMsg)).toBe('Paid with card **** **** **** 4242 at POS');
  });

  it('does not falsely redact toppings, shipping_*, or company keys', () => {
    const redacted = redactSensitiveData({
      toppings: ['boba', 'jelly'],
      shipping_address: '123 Sa Dec',
      shippingFee: 15000,
      company: 'Aura Space',
      pin: '0000',
      staffPin: '123456',
      card_pan: '4111111111114242',
      cvv: '999',
    }) as Record<string, unknown>;

    expect(redacted.toppings).toEqual(['boba', 'jelly']);
    expect(redacted.shipping_address).toBe('123 Sa Dec');
    expect(redacted.shippingFee).toBe(15000);
    expect(redacted.company).toBe('Aura Space');
    expect(redacted.pin).toBe('[REDACTED]');
    expect(redacted.staffPin).toBe('[REDACTED]');
    expect(redacted.card_pan).toBe('[REDACTED]');
    expect(redacted.cvv).toBe('[REDACTED]');
  });
});

describe('AuditLogger & writeCanonicalAuditLog', () => {
  it('inserts on the first SQL statement without passing string id into INTEGER PRIMARY KEY', async () => {
    const { db, calls } = createMockDb();
    const logger = new AuditLogger(db);

    await logger.log({
      actor_id: 'staff_1',
      actor_name: 'Alice',
      action: 'order.update',
      resource_type: 'order',
      resource_id: 'ord_1',
      tenant_id: 'tenant_a',
      details: JSON.stringify({
        toppings: ['pearl'],
        password: 'super-secret-password',
        note: 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.abc123signatureXYZ',
      }),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].sql).not.toMatch(/\(\s*id\s*,/i);
    const detailsParam = String(calls[0].params.find((p) => typeof p === 'string' && p.includes('eventId')));
    expect(detailsParam).not.toContain('super-secret-password');
    expect(detailsParam).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(detailsParam).toContain('[REDACTED]');
    expect(detailsParam).toContain('[JWT_REDACTED]');
    expect(detailsParam).toContain('pearl');
  });

  it('writeCanonicalAuditLog omits string id on first INSERT', async () => {
    const { db, calls } = createMockDb();
    const res = await writeCanonicalAuditLog(db, {
      actor: { id: 'u1', name: 'Admin', tenantId: 'hq' },
      tenantId: 'hq',
      action: 'tenant.override',
      resourceType: 'tenant',
      resourceId: 'store_2',
      outcome: 'rejected',
    });

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).not.toMatch(/\(\s*id\s*,/i);
    expect(calls[0].params).toContain('rejected');
  });
});

describe('QueryBooleanSchema across route query schemas', () => {
  it('parses "false" and "0" as false, and "true" and "1" as true', () => {
    expect(QueryBooleanSchema.parse('false')).toBe(false);
    expect(QueryBooleanSchema.parse('0')).toBe(false);
    expect(QueryBooleanSchema.parse('true')).toBe(true);
    expect(QueryBooleanSchema.parse('1')).toBe(true);

    expect(summarySchema.parse({ compare: 'false' }).compare).toBe(false);
    expect(summarySchema.parse({ compare: '0' }).compare).toBe(false);
    expect(summarySchema.parse({ compare: 'true' }).compare).toBe(true);

    expect(CategoryRoutes.list.request.query.parse({ isActive: 'false' }).isActive).toBe(false);
    expect(CategoryRoutes.tree.request.query.parse({ isActive: '0' }).isActive).toBe(false);
    expect(AuthRoutes.listStaff.request.query.parse({ isActive: 'false' }).isActive).toBe(false);
    expect(CronRoutes.list.request.query.parse({ isActive: 'false' }).isActive).toBe(false);
    expect(supplierRoutes.list.request.query.parse({ isActive: 'false', is_active: '0' })).toMatchObject({
      isActive: false,
      is_active: false,
    });
  });
});
