import { describe, expect, it } from 'vitest';
import { hasAllowedRole, normalizeRole } from '../auth';

describe('auth role equivalence', () => {
  it('normalizes Vietnamese and alias operational roles to canonical roles', () => {
    expect(normalizeRole('bep')).toBe('kitchen');
    expect(normalizeRole('phuc_vu')).toBe('waiter');
    expect(normalizeRole('rider')).toBe('shipper');
    expect(normalizeRole('kitchen')).toBe('kitchen');
    expect(normalizeRole('waiter')).toBe('waiter');
    expect(normalizeRole('shipper')).toBe('shipper');
    expect(normalizeRole('  Phuc_Vu  ')).toBe('waiter');
  });

  it('matches equivalent roles bidirectionally in hasAllowedRole', () => {
    expect(hasAllowedRole('bep', ['kitchen'])).toBe(true);
    expect(hasAllowedRole('kitchen', ['bep'])).toBe(true);
    expect(hasAllowedRole('phuc_vu', ['waiter'])).toBe(true);
    expect(hasAllowedRole('waiter', ['phuc_vu'])).toBe(true);
    expect(hasAllowedRole('rider', ['shipper'])).toBe(true);
    expect(hasAllowedRole('shipper', ['rider'])).toBe(true);
  });

  it('rejects unrelated or empty roles', () => {
    expect(hasAllowedRole('bep', ['owner', 'admin', 'manager'])).toBe(false);
    expect(hasAllowedRole('phuc_vu', ['kitchen', 'shipper'])).toBe(false);
    expect(hasAllowedRole('rider', ['waiter', 'cashier'])).toBe(false);
    expect(hasAllowedRole('', ['staff'])).toBe(false);
  });
});
