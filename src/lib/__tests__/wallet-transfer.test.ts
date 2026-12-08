import { describe, it, expect, beforeEach } from 'vitest';
import { beginWalletCartTransfer, claimWalletCartTransfer, clearWalletCartTransfer, getWalletCartTransferToken } from '../wallet-transfer';

const MOCK_ITEMS = [
  { id: 'coffee001', productId: 'coffee001', name: 'Cà Phê', price: 35000, quantity: 2, image: 'https://example.com/coffee.jpg' },
  { id: 'cake002', productId: 'cake002', name: 'Bánh', price: 45000, quantity: 1 },
];

describe('wallet-transfer', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    clearWalletCartTransfer();
  });

  describe('beginWalletCartTransfer', () => {
    it('returns a UUID token', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });

    it('stores items and tenant in sessionStorage', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      expect(getWalletCartTransferToken()).toBe(token);
    });

    it('normalizes empty tenant to "default"', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, '');
      const claimed = claimWalletCartTransfer(token);
      expect(claimed).toEqual({ items: MOCK_ITEMS, tenantId: 'default' });
    });

    it('sanitizes items by removing extra properties', () => {
      const dirtyItems = [{ id: 'x', name: 'Test', price: 100, quantity: 1, extraProp: 'should be removed' }];
      const token = beginWalletCartTransfer(dirtyItems, 'tenant_a');
      expect(token).toBeTruthy();
      const claimed = claimWalletCartTransfer(token);
      expect(claimed).toEqual({ items: [{ id: 'x', name: 'Test', price: 100, quantity: 1 }], tenantId: 'tenant_a' });
    });

    it('returns empty items array for invalid items', () => {
      const token = beginWalletCartTransfer([], 'tenant_a');
      const claimed = claimWalletCartTransfer(token);
      expect(claimed).toEqual({ items: [], tenantId: 'tenant_a' });
    });
  });

  describe('claimWalletCartTransfer', () => {
    it('returns null when no transfer exists', () => {
      expect(claimWalletCartTransfer(null)).toBeNull();
      expect(claimWalletCartTransfer('dummy-token')).toBeNull();
    });

    it('returns null when token does not match', () => {
      beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      expect(claimWalletCartTransfer('wrong-token')).toBeNull();
      expect(claimWalletCartTransfer('')).toBeNull();
    });

    it('transfers items only when exact token matches', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      const result = claimWalletCartTransfer(token);
      expect(result).toEqual({ items: MOCK_ITEMS, tenantId: 'tenant_a' });
    });

    it('is one-use: removed after first claim attempt', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      claimWalletCartTransfer(token);
      expect(getWalletCartTransferToken()).toBeNull();
    });

    it('does NOT clear transfer when token does not match', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      claimWalletCartTransfer('wrong-token');
      // Transfer must remain available for later correct-token attempts
      expect(getWalletCartTransferToken()).toBe(token);
    });

    it('returns items with tenantId for verification', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_specific');
      const result = claimWalletCartTransfer(token);
      expect(result?.tenantId).toBe('tenant_specific');
    });
  });

  describe('clearWalletCartTransfer', () => {
    it('removes the transfer record', () => {
      const token = beginWalletCartTransfer(MOCK_ITEMS, 'tenant_a');
      expect(getWalletCartTransferToken()).toBe(token);
      clearWalletCartTransfer();
      expect(getWalletCartTransferToken()).toBeNull();
    });
  });
});