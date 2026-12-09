import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeBudget, evaluatePurchase } from '../../src/agent-links/policy.js';
import type { Mandate, Merchant, PurchaseRequest } from '../../src/agent-links/types.js';
import { startOfBangkokDay, startOfBangkokMonth } from '../../src/agent-links/util.js';

const now = new Date('2026-12-10T03:00:00.000Z'); // 10:00 Bangkok

const mandate = (overrides: Partial<Mandate> = {}): Mandate => ({
  id: 'mdt_1',
  userId: 'usr_1',
  agentName: 'Claude',
  currency: 'THB',
  limits: { perPurchase: 300_000, daily: 500_000, monthly: 2_000_000 },
  merchants: { mode: 'any_verified' },
  approval: { mode: 'always' },
  maxPendingRequests: 3,
  linkTtlSeconds: 900,
  shareLinkWithAgent: true,
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

const merchant = (overrides: Partial<Merchant> = {}): Merchant => ({
  id: 'mch_1',
  name: 'Coffee',
  category: 'food_and_beverage',
  country: 'TH',
  verified: true,
  paymentMethods: ['promptpay'],
  linkProvider: 'simulated',
  agentRefundWindowDays: 14,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

let seq = 0;
const purchase = (overrides: Partial<PurchaseRequest> = {}): PurchaseRequest => ({
  id: `pr_${++seq}`,
  mandateId: 'mdt_1',
  userId: 'usr_1',
  merchantId: 'mch_1',
  merchantName: 'Coffee',
  agentName: 'Claude',
  purpose: 'test',
  items: [],
  amount: 100_000,
  currency: 'THB',
  status: 'awaiting_approval',
  link: { provider: 'simulated', id: `link_${seq}`, url: 'http://x', expiresAt: '2026-12-10T03:10:00.000Z' },
  latePayments: [],
  refunds: [],
  refundedAmount: 0,
  events: [],
  createdAt: '2026-12-10T02:55:00.000Z',
  updatedAt: '2026-12-10T02:55:00.000Z',
  ...overrides,
});

const paid = (amount: number, paidAt: string, refundedAmount = 0) =>
  purchase({
    status: refundedAmount ? 'partially_refunded' : 'paid',
    amount,
    refundedAmount,
    payment: { chargeId: `chrg_${seq}`, amount, paidAt },
    createdAt: paidAt,
  });

const codes = (d: ReturnType<typeof evaluatePurchase>) => d.violations.map((v) => v.code);

describe('Bangkok calendar windows', () => {
  it('starts the day at 00:00 UTC+7', () => {
    assert.equal(startOfBangkokDay(new Date('2026-12-10T03:00:00Z')).toISOString(), '2026-12-09T17:00:00.000Z');
    // 23:30 UTC on Dec 9 is already 06:30 on Dec 10 in Bangkok.
    assert.equal(startOfBangkokDay(new Date('2026-12-09T23:30:00Z')).toISOString(), '2026-12-09T17:00:00.000Z');
  });

  it('starts the month on the 1st at 00:00 UTC+7', () => {
    assert.equal(startOfBangkokMonth(new Date('2026-12-10T03:00:00Z')).toISOString(), '2026-11-30T17:00:00.000Z');
  });
});

describe('evaluatePurchase', () => {
  it('allows a purchase inside every limit', () => {
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 39_000, currency: 'THB', purchases: [], now });
    assert.equal(d.allowed, true);
    assert.deepEqual(d.violations, []);
    assert.equal(d.budget.daily?.remaining, 500_000);
  });

  it('rejects revoked and expired mandates', () => {
    const revoked = evaluatePurchase({
      mandate: mandate({ status: 'revoked' }),
      merchant: merchant(),
      amount: 39_000,
      currency: 'THB',
      purchases: [],
      now,
    });
    assert.deepEqual(codes(revoked), ['mandate_revoked']);
    const expired = evaluatePurchase({
      mandate: mandate({ expiresAt: '2026-12-10T02:00:00.000Z' }),
      merchant: merchant(),
      amount: 39_000,
      currency: 'THB',
      purchases: [],
      now,
    });
    assert.deepEqual(codes(expired), ['mandate_expired']);
  });

  it('rejects unverified, out-of-allowlist and blocked-category merchants', () => {
    const d = evaluatePurchase({
      mandate: mandate({ merchants: { mode: 'allowlist', merchantIds: ['mch_other'], blockedCategories: ['electronics'] } }),
      merchant: merchant({ verified: false, category: 'electronics' }),
      amount: 39_000,
      currency: 'THB',
      purchases: [],
      now,
    });
    assert.deepEqual(codes(d), ['merchant_not_verified', 'merchant_not_allowed', 'merchant_category_blocked']);
  });

  it('enforces the per-purchase limit', () => {
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 300_001, currency: 'THB', purchases: [], now });
    assert.deepEqual(codes(d), ['per_purchase_limit']);
  });

  it('counts requests awaiting approval as reserved budget', () => {
    const purchases = [purchase({ amount: 250_000 }), purchase({ amount: 200_000 })];
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 60_000, currency: 'THB', purchases, now });
    assert.deepEqual(codes(d), ['daily_limit']);
    assert.equal(d.budget.daily?.reserved, 450_000);
    assert.equal(d.budget.daily?.remaining, 50_000);
  });

  it('ignores requests whose link has expired', () => {
    const stale = purchase({ amount: 450_000, link: { provider: 'simulated', id: 'l', url: 'x', expiresAt: '2026-12-10T02:59:00.000Z' } });
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 60_000, currency: 'THB', purchases: [stale], now });
    assert.equal(d.allowed, true);
    assert.equal(d.budget.pendingRequests, 0);
  });

  it('counts paid purchases net of refunds, by Bangkok day and month', () => {
    const purchases = [
      paid(300_000, '2026-12-09T18:00:00.000Z', 100_000), // today (01:00 Bangkok), net 200k
      paid(250_000, '2026-12-09T16:00:00.000Z'), // yesterday 23:00 Bangkok: month only
      paid(500_000, '2026-11-30T16:00:00.000Z'), // Nov 30 23:00 Bangkok: neither
    ];
    const b = computeBudget(mandate(), purchases, now);
    assert.equal(b.daily?.spent, 200_000);
    assert.equal(b.monthly?.spent, 450_000);
  });

  it('enforces monthly and lifetime limits', () => {
    const purchases = [paid(280_000, '2026-12-01T03:00:00.000Z')];
    const d = evaluatePurchase({
      mandate: mandate({ limits: { perPurchase: 300_000, monthly: 300_000, lifetime: 290_000 } }),
      merchant: merchant(),
      amount: 30_000,
      currency: 'THB',
      purchases,
      now,
    });
    assert.deepEqual(codes(d), ['monthly_limit', 'lifetime_limit']);
  });

  it('caps the number of requests waiting for approval', () => {
    const purchases = [purchase({ amount: 1 }), purchase({ amount: 1 }), purchase({ amount: 1 })];
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 2_000, currency: 'THB', purchases, now });
    assert.deepEqual(codes(d), ['too_many_pending']);
  });

  it('rejects invalid amounts and currencies', () => {
    const d = evaluatePurchase({ mandate: mandate(), merchant: merchant(), amount: 10.5, currency: 'USD' as any, purchases: [], now });
    assert.deepEqual(codes(d), ['currency_mismatch', 'amount_invalid']);
  });
});
