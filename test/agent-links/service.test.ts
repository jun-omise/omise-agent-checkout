import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentLinksError } from '../../src/agent-links/util.js';
import { COFFEE, MINUTE, STATIONERY, TRIPS, UNVERIFIED, setup } from './helpers.js';

const coffee = (quantity = 1, extra: Record<string, unknown> = {}) => ({
  merchantId: COFFEE,
  items: [{ sku: 'RR-ARABICA-250', quantity }],
  purpose: 'Restock coffee beans for the office',
  ...extra,
});

async function requestOk(ctx: Awaited<ReturnType<typeof setup>>, input = coffee()) {
  const result = await ctx.service.requestPurchase(ctx.mandate, input);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('unreachable');
  return result.purchase;
}

describe('purchase lifecycle', () => {
  it('prices from the catalog, sends an approval link, and records the payment', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx, coffee(2));
    assert.equal(p.status, 'awaiting_approval');
    assert.equal(p.amount, 78_000);
    assert.deepEqual(p.items[0], { sku: 'RR-ARABICA-250', name: 'Chiang Rai Arabica beans 250 g', unitPrice: 39_000, quantity: 2, amount: 78_000 });
    assert.equal(p.link.expiresAt, new Date(ctx.clock.current.getTime() + 15 * MINUTE).toISOString());
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested']);
    assert.equal(ctx.notifier.sent[0].purchase.link.url, p.link.url);

    ctx.clock.advance(3 * MINUTE);
    await ctx.simulated.simulatePayment(p.link.id, { method: 'promptpay' });

    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'paid');
    assert.equal(after.payment?.amount, 78_000);
    assert.equal(after.payment?.method, 'promptpay');
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested', 'paid']);

    const budget = await ctx.service.getBudget(ctx.mandate);
    assert.equal(budget.daily?.spent, 78_000);
    assert.equal(budget.pendingRequests, 0);
  });

  it('records a declined attempt and still accepts a later payment', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx);
    await ctx.simulated.simulatePayment(p.link.id, { method: 'card', outcome: 'failed' });
    assert.equal((await ctx.service.getPurchase(p.id)).status, 'awaiting_approval');
    await ctx.simulated.simulatePayment(p.link.id, { method: 'truemoney' });
    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'paid');
    assert.deepEqual(after.events.map((e) => e.type), ['requested', 'payment_failed', 'paid']);
  });

  it('expires unpaid requests, closes the link and releases the reserved budget', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx);
    assert.equal((await ctx.service.getBudget(ctx.mandate)).daily?.reserved, 39_000);

    ctx.clock.advance(16 * MINUTE);
    const result = await ctx.service.sweep();
    assert.equal(result.expired, 1);
    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'expired');
    assert.equal(ctx.simulated.getLink(p.link.id)?.disabled, true);
    assert.equal((await ctx.service.getBudget(ctx.mandate)).daily?.reserved, 0);
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested', 'expired']);
  });

  it('refunds a payment that arrives after the request was cancelled when the link cannot be disabled', async () => {
    const ctx = await setup({ supportsDisable: false }); // like the classic Links API
    const p = await requestOk(ctx);
    const cancelled = await ctx.service.cancelPurchase(ctx.mandate, p.id);
    assert.equal(cancelled.status, 'cancelled');

    await ctx.simulated.simulatePayment(p.link.id, { method: 'promptpay' });
    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'cancelled');
    assert.equal(after.latePayments.length, 1);
    assert.ok(after.latePayments[0].refundId, 'late payment should be refunded');
    assert.equal(ctx.simulated.getLink(p.link.id)?.refunds[0].amount, 39_000);
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested', 'cancelled', 'late_payment_refunded']);
  });

  it('refunds a payment made after expiry, found by the late-payment sweep', async () => {
    const ctx = await setup({ supportsDisable: false });
    const p = await requestOk(ctx);
    ctx.clock.advance(16 * MINUTE);
    await ctx.service.sweep();
    // Pay through the still-open link without the webhook reaching us.
    const link = ctx.simulated.getLink(p.link.id)!;
    link.charges.push({ id: 'chrg_late', linkId: p.link.id, amount: 39_000, currency: 'THB', status: 'successful', paidAt: ctx.clock.now().toISOString() });
    (ctx.simulated as any).charges.set('chrg_late', link.charges[0]);

    const result = await ctx.service.sweep();
    assert.equal(result.latePaymentsChecked, 1);
    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'expired');
    assert.equal(after.latePayments[0].chargeId, 'chrg_late');
    assert.ok(after.latePayments[0].refundId);
  });

  it('is idempotent per mandate and key', async () => {
    const ctx = await setup();
    const first = await ctx.service.requestPurchase(ctx.mandate, coffee(1, { idempotencyKey: 'k1' }));
    const second = await ctx.service.requestPurchase(ctx.mandate, coffee(1, { idempotencyKey: 'k1' }));
    assert.ok(first.ok && second.ok);
    if (!first.ok || !second.ok) return;
    assert.equal(second.purchase.id, first.purchase.id);
    assert.equal(second.created, false);
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested']);
  });

  it('does not let parallel requests overrun the daily limit', async () => {
    const ctx = await setup();
    // ฿2,400 each against a ฿5,000 daily limit: only two fit.
    const trip = { merchantId: TRIPS, items: [{ sku: 'AD-ISLAND-ADULT', quantity: 1 }], purpose: 'Day trip' };
    const results = await Promise.all([1, 2, 3].map(() => ctx.service.requestPurchase(ctx.mandate, trip)));
    assert.equal(results.filter((r) => r.ok).length, 2);
    const rejected = results.find((r) => !r.ok);
    assert.ok(rejected && !rejected.ok && rejected.violations.some((v) => v.code === 'daily_limit'));
  });
});

describe('policy enforcement through the service', () => {
  it('rejects unverified merchants without contacting the user', async () => {
    const ctx = await setup();
    const result = await ctx.service.requestPurchase(ctx.mandate, {
      merchantId: UNVERIFIED,
      items: [{ sku: 'UG-EARBUDS', quantity: 1 }],
      purpose: 'Earbuds',
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.deepEqual(result.violations.map((v) => v.code), ['merchant_not_verified']);
    assert.deepEqual(ctx.notifier.sent, []);
  });

  it('rejects purchases over the per-purchase limit', async () => {
    const ctx = await setup();
    const result = await ctx.service.requestPurchase(ctx.mandate, {
      merchantId: STATIONERY,
      items: [{ sku: 'SS-USBC-HUB', quantity: 3 }],
      purpose: 'Hubs for the team',
    });
    assert.ok(!result.ok && result.violations[0].code === 'per_purchase_limit');
  });

  it('rejects everything after the mandate is revoked, and cancels open requests', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx);
    await ctx.service.revokeMandate(ctx.user.id, ctx.mandate.id);
    assert.equal((await ctx.service.getPurchase(p.id)).status, 'cancelled');
    const result = await ctx.service.requestPurchase(ctx.mandate, coffee());
    assert.ok(!result.ok && result.violations.some((v) => v.code === 'mandate_revoked'));
  });

  it('validates SKUs, quantities and the ฿20 minimum', async () => {
    const ctx = await setup();
    await assert.rejects(
      ctx.service.requestPurchase(ctx.mandate, { merchantId: COFFEE, items: [{ sku: 'NOPE', quantity: 1 }], purpose: 'x x x' }),
      (e: unknown) => e instanceof AgentLinksError && e.code === 'unknown_sku'
    );
    await assert.rejects(
      ctx.service.requestPurchase(ctx.mandate, { merchantId: COFFEE, items: [{ sku: 'RR-DRIP-10', quantity: 0 }], purpose: 'x x x' }),
      (e: unknown) => e instanceof AgentLinksError && e.code === 'invalid_request'
    );
    const tiny = await ctx.service.registerMerchant(
      { name: 'Tiny', category: 'misc', verified: true, paymentMethods: [], linkProvider: 'simulated' },
      new (await import('../../src/agent-links/catalog.js')).InMemoryCatalog([
        { sku: 'T1', name: 'Sticker', price: 1_000, currency: 'THB', inStock: true },
      ])
    );
    await assert.rejects(
      ctx.service.requestPurchase(ctx.mandate, { merchantId: tiny.id, items: [{ sku: 'T1', quantity: 1 }], purpose: 'Sticker' }),
      (e: unknown) => e instanceof AgentLinksError && e.code === 'amount_too_small'
    );
  });
});

describe('provider failures', () => {
  it('turns a link-creation failure into a retryable error and stores nothing', async () => {
    const ctx = await setup();
    ctx.simulated.createLink = async () => {
      throw { object: 'error', code: 'service_unavailable', message: 'Omise is down' }; // SDK-style rejection
    };
    await assert.rejects(
      ctx.service.requestPurchase(ctx.mandate, coffee(1, { idempotencyKey: 'retry-me' })),
      (e: unknown) => e instanceof AgentLinksError && e.status === 502 && e.code === 'payment_link_failed'
    );
    assert.deepEqual(await ctx.service.listPurchases({ mandateId: ctx.mandate.id }), []);
    assert.deepEqual(ctx.notifier.sent, []);
  });
});

describe('refunds', () => {
  it('lets the agent request a refund and the merchant execute it', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx, coffee(2));
    await ctx.simulated.simulatePayment(p.link.id);

    const requested = await ctx.service.requestRefund(ctx.mandate, p.id, { reason: 'One bag arrived damaged', amount: 39_000 });
    assert.equal(requested.status, 'refund_requested');

    const refunded = await ctx.service.executeRefund(p.id);
    assert.equal(refunded.status, 'partially_refunded');
    assert.equal(refunded.refundedAmount, 39_000);
    assert.ok(refunded.refunds[0].refundId);
    assert.equal((await ctx.service.getBudget(ctx.mandate)).daily?.spent, 39_000);

    const rest = await ctx.service.executeRefund(p.id, { reason: 'Goodwill' });
    assert.equal(rest.status, 'refunded');
    assert.equal(rest.refundedAmount, 78_000);
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested', 'paid', 'refunded', 'refunded']);
  });

  it('refuses refund requests outside the merchant window or for unpaid purchases', async () => {
    const ctx = await setup();
    const unpaid = await requestOk(ctx);
    await assert.rejects(
      ctx.service.requestRefund(ctx.mandate, unpaid.id, { reason: 'test' }),
      (e: unknown) => e instanceof AgentLinksError && e.code === 'invalid_state'
    );
    await ctx.simulated.simulatePayment(unpaid.link.id);
    ctx.clock.advance(15 * 24 * 60 * MINUTE);
    await assert.rejects(
      ctx.service.requestRefund(ctx.mandate, unpaid.id, { reason: 'late' }),
      (e: unknown) => e instanceof AgentLinksError && e.code === 'refund_window_closed'
    );
  });
});

describe('charge notifications are untrusted', () => {
  it('ignores a charge that the provider does not tie to the purchase link', async () => {
    const ctx = await setup();
    const a = await requestOk(ctx);
    const b = await requestOk(ctx, { ...coffee(), merchantId: STATIONERY, items: [{ sku: 'SS-A4-500', quantity: 1 }] });
    const chargeForB = await ctx.simulated.simulatePayment(b.link.id);

    // A forged notification claims B's charge paid A.
    const result = await ctx.service.handleChargeNotification({ provider: 'simulated', chargeId: chargeForB.id, purchaseId: a.id });
    assert.equal(result?.status, 'awaiting_approval');
    assert.equal((await ctx.service.getPurchase(a.id)).latePayments.length, 0);
    assert.equal(ctx.simulated.getLink(b.link.id)?.refunds.length, 0, "must never refund someone else's charge");
  });

  it('ignores a notification for a charge the provider does not know', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx);
    const result = await ctx.service.handleChargeNotification({ provider: 'simulated', chargeId: 'chrg_forged', purchaseId: p.id });
    assert.equal(result?.status, 'awaiting_approval');
    assert.ok(ctx.logs.some((l) => l.includes('could not verify')));
  });

  it('applies each charge once even if notified repeatedly', async () => {
    const ctx = await setup();
    const p = await requestOk(ctx);
    const charge = await ctx.simulated.simulatePayment(p.link.id);
    await Promise.all(
      [1, 2, 3].map(() => ctx.service.handleChargeNotification({ provider: 'simulated', chargeId: charge.id, linkId: p.link.id }))
    );
    const after = await ctx.service.getPurchase(p.id);
    assert.equal(after.status, 'paid');
    assert.equal(after.events.filter((e) => e.type === 'paid').length, 1);
    assert.equal(after.latePayments.length, 0);
    assert.deepEqual(ctx.notifier.kinds(), ['approval_requested', 'paid']);
  });
});
