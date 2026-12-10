/**
 * The interactive demo replays these storyboards against the real engine in the
 * browser. Running them headless here keeps the demo honest: if the service
 * changes behaviour, the story it tells fails loudly instead of drifting.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { DemoEngine, type EngineEvent } from '../../demo/agent-links/engine.js';
import { SCENARIOS, type Director } from '../../demo/agent-links/scenarios.js';
import { buildAgentLinksApp, loadConfig } from '../../src/agent-links/app.js';

interface Played {
  engine: DemoEngine;
  events: EngineEvent[];
  calls: Array<{ name: string; args: Record<string, unknown>; isError: boolean; result: any }>;
}

async function play(id: string): Promise<Played> {
  const scenario = SCENARIOS.find((s) => s.id === id)!;
  const engine = await DemoEngine.create({ locale: 'th', linksCanBeClosed: scenario.linksCanBeClosed });
  const events: EngineEvent[] = [];
  engine.on((e) => events.push(e));
  const calls: Played['calls'] = [];
  const pay = async (purchaseId: string, method: string) => {
    const purchase = (await engine.purchases()).find((p) => p.id === purchaseId)!;
    await engine.pay(purchase.link.id, method);
    return method;
  };
  const director: Director = {
    t: (_ja, en) => en,
    step: async () => {},
    user: async () => {},
    agent: async () => {},
    async tool(name, args = {}) {
      const outcome = await engine.tool(name, args);
      calls.push({ name, args, ...outcome });
      assert.equal(outcome.isError, false, `${name} failed: ${JSON.stringify(outcome.result)}`);
      return outcome.result;
    },
    waiting: () => {},
    approve: pay,
    payQuietly: async (purchaseId, method) => {
      await pay(purchaseId, method);
    },
    phoneNote: () => {},
    timeJump: async (minutes) => {
      await engine.advance(minutes * 60_000);
    },
    forgeWebhook: (purchaseId) => engine.forgeWebhook(purchaseId),
    merchantRefund: async (purchaseId) => {
      await engine.merchantRefund(purchaseId);
    },
  };
  await scenario.run(director);
  return { engine, events, calls };
}

const requests = (played: Played) => played.calls.filter((c) => c.name === 'request_purchase');
const notices = (played: Played) => played.events.filter((e) => e.type === 'notification').map((e) => (e as any).kind);

describe('demo storyboards against the real engine', () => {
  it('basic: paying the single-use link approves and completes the purchase', async () => {
    const played = await play('basic');
    const [purchase] = await played.engine.purchases();
    assert.equal(purchase.status, 'paid');
    assert.equal(purchase.payment?.method, 'promptpay');
    assert.deepEqual(notices(played), ['approval_requested', 'paid']);
    assert.ok(played.events.some((e) => e.type === 'verified' && e.outcome === 'paid'));
  });

  it('limits: an over-limit request never reaches the user; a smaller one does', async () => {
    const played = await play('limits');
    const [rejected, accepted] = requests(played);
    assert.equal(rejected.result.result, 'rejected_by_mandate');
    assert.deepEqual(rejected.result.violations.map((v: any) => v.code), ['per_purchase_limit']);
    assert.equal(accepted.result.status, 'awaiting_approval');
    const purchases = await played.engine.purchases();
    assert.equal(purchases.length, 1);
    assert.equal(purchases[0].status, 'paid');
    assert.deepEqual(notices(played), ['approval_requested', 'paid']);
  });

  it('fanout: pending requests reserve budget, and cancelling releases it', async () => {
    const played = await play('fanout');
    const [first, second, third] = requests(played);
    assert.equal(first.result.status, 'awaiting_approval');
    assert.equal(second.result.status, 'awaiting_approval');
    assert.deepEqual(third.result.violations.map((v: any) => v.code), ['daily_limit']);
    const byId = new Map((await played.engine.purchases()).map((p) => [p.id, p]));
    assert.equal(byId.get(first.result.id)?.status, 'paid');
    assert.equal(byId.get(second.result.id)?.status, 'cancelled');
    assert.equal(played.engine.link(byId.get(second.result.id)!.link.id)?.disabled, true);
  });

  it('trust: unverified merchants are refused and a forged webhook changes nothing', async () => {
    const played = await play('trust');
    const [unverified, drip] = requests(played);
    assert.deepEqual(unverified.result.violations.map((v: any) => v.code), ['merchant_not_verified']);
    const ignored = played.events.find((e) => e.type === 'verified' && e.chargeId === 'chrg_forged_8f2c1a');
    assert.equal((ignored as any)?.outcome, 'ignored');
    assert.equal((ignored as any)?.status, 'awaiting_approval');
    const purchase = (await played.engine.purchases()).find((p) => p.id === drip.result.id)!;
    assert.equal(purchase.status, 'paid');
    assert.equal(purchase.payment?.method, 'card');
  });

  it('late: an expired request refunds a payment made through its old link', async () => {
    const played = await play('late');
    const [purchase] = await played.engine.purchases();
    assert.equal(purchase.status, 'expired');
    assert.equal(purchase.latePayments.length, 1);
    assert.ok(purchase.latePayments[0].refundId);
    assert.deepEqual(notices(played), ['approval_requested', 'expired', 'late_payment_refunded']);
    const budget = await played.engine.budget();
    assert.equal(budget.daily?.spent, 0);
  });

  it('refund: the agent requests, the merchant refunds, the budget follows', async () => {
    const played = await play('refund');
    const [purchase] = await played.engine.purchases();
    assert.equal(purchase.status, 'partially_refunded');
    assert.equal(purchase.refundedAmount, 39000);
    const budget = await played.engine.budget();
    assert.equal(budget.daily?.spent, purchase.amount - 39000);
    assert.equal(notices(played).at(-1), 'refunded');
  });

  it('every scenario declares the number of narration steps it plays', async () => {
    for (const scenario of SCENARIOS) {
      let steps = 0;
      const engine = await DemoEngine.create({ locale: 'en', linksCanBeClosed: scenario.linksCanBeClosed });
      const pay = async (purchaseId: string, method: string) => {
        const purchase = (await engine.purchases()).find((p) => p.id === purchaseId)!;
        await engine.pay(purchase.link.id, method);
        return method;
      };
      await scenario.run({
        t: (_ja, en) => en,
        step: async () => void steps++,
        user: async () => {},
        agent: async () => {},
        tool: async (name, args = {}) => (await engine.tool(name, args)).result,
        waiting: () => {},
        approve: pay,
        payQuietly: async (id, m) => void (await pay(id, m)),
        phoneNote: () => {},
        timeJump: async (m) => void (await engine.advance(m * 60_000)),
        forgeWebhook: (id) => engine.forgeWebhook(id),
        merchantRefund: async (id) => void (await engine.merchantRefund(id)),
      });
      assert.equal(steps, scenario.steps, `${scenario.id} plays ${steps} steps but declares ${scenario.steps}`);
    }
  });
});

describe('demo page', () => {
  it('is built and served at /demo', async () => {
    const page = new URL('../../public/agent-links-demo.html', import.meta.url);
    assert.ok(existsSync(page), 'run npm run build:demo');
    assert.match(readFileSync(page, 'utf8'), /Agent Links/);

    const { app } = buildAgentLinksApp({ ...loadConfig({}), enableSimulated: true }, { log: () => {} });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/demo`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    } finally {
      server.close();
    }
  });
});
