import { describe, it, expect } from 'vitest';
import { openApiApp } from './openapi';
import { LoyaltyRewardCreateSchema, LoyaltyRewardUpdateSchema } from '../schemas/loyalty/models';
import { PromotionCreateSchema, PromotionUpdateSchema, PromotionUseRequestSchema } from '../schemas/promotions/models';
import { getHealth } from '../routes/health';
import type { Env } from '../types/env';

describe('Wave 2C regression checks', () => {
  it('GET /api/json returns 200 with valid OpenAPI 3.1 document', async () => {
    const res = await openApiApp.request('/api/json');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { openapi?: string; paths?: Record<string, unknown> };
    expect(body.openapi).toBe('3.1.0');
    expect(body.paths).toBeDefined();
    expect(Object.keys(body.paths || {}).length).toBeGreaterThan(0);
  });

  it('LoyaltyReward schemas reject percent > 100 and non-https imageUrl', () => {
    expect(
      LoyaltyRewardCreateSchema.safeParse({
        name: 'Bad Percent',
        pointsCost: 100,
        type: 'percent',
        value: 150,
      }).success
    ).toBe(false);

    expect(
      LoyaltyRewardCreateSchema.safeParse({
        name: 'Bad URL',
        pointsCost: 100,
        type: 'discount',
        value: 10000,
        imageUrl: 'javascript:alert(1)',
      }).success
    ).toBe(false);

    expect(
      LoyaltyRewardUpdateSchema.safeParse({
        type: 'percent',
        value: 101,
      }).success
    ).toBe(false);

    expect(
      LoyaltyRewardCreateSchema.safeParse({
        name: 'Valid Reward',
        pointsCost: 100,
        type: 'percent',
        value: 20,
        imageUrl: 'https://cdn.auraspace.cafe/reward.png',
      }).success
    ).toBe(true);
  });

  it('Promotion schemas accept flat fields, cap percentage <= 100, and allow prefixed IDs', () => {
    const createParsed = PromotionCreateSchema.safeParse({
      name: 'Summer Sale',
      code: 'SUMMER20',
      discountType: 'percentage',
      discountValue: 20,
      maxUses: 100,
      minOrderValue: 50000,
    });
    expect(createParsed.success).toBe(true);
    if (createParsed.success) {
      expect(createParsed.data.discountValue).toBe(20);
      expect(createParsed.data.maxUses).toBe(100);
    }

    expect(
      PromotionCreateSchema.safeParse({
        name: 'Over 100%',
        code: 'OVER100',
        discountType: 'percentage',
        discountValue: 120,
      }).success
    ).toBe(false);

    expect(
      PromotionUpdateSchema.safeParse({
        discountType: 'percentage',
        discountValue: 150,
      }).success
    ).toBe(false);

    expect(
      PromotionUseRequestSchema.safeParse({
        promotionId: 'PROMO_123',
        orderId: 'ORD_456',
        discountAmount: 10000,
      }).success
    ).toBe(true);
  });

  it('getHealth returns unhealthy when D1 probe fails', async () => {
    const fakeEnv = {
      AURA_DB: {
        prepare: () => ({
          first: async () => {
            throw new Error('D1 unavailable');
          },
        }),
      },
    } as unknown as Env;

    const result = await getHealth(fakeEnv, true);
    expect(result.status).toBe('unhealthy');
    expect(result.d1).toBe('error');
    expect(result.readiness).toBe(false);
  });
});
