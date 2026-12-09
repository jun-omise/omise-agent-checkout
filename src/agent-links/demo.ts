#!/usr/bin/env node
/**
 * Walks through the Agent Links+ flow in one process, with the simulator:
 *   npm run demo:links
 */
import { ConsoleNotifier } from './notifier.js';
import { SimulatedProvider } from './providers/simulated.js';
import { ProviderRegistry } from './providers/types.js';
import { seedDemoMerchants, seedDemoWallet } from './seed.js';
import { AgentLinksService } from './service.js';
import { InMemoryAgentLinksStore } from './store.js';
import { formatMoney } from './util.js';

const step = (n: number, text: string) => console.log(`\n\x1b[1m${n}. ${text}\x1b[0m`);
const baht = (satang: number) => formatMoney(satang, 'THB');

async function main() {
  const simulated = new SimulatedProvider({ baseUrl: 'http://localhost:3100' });
  const service = new AgentLinksService({
    store: new InMemoryAgentLinksStore(),
    providers: new ProviderRegistry().register(simulated),
    notifier: new ConsoleNotifier((line) => console.log(`   📱 ${line.replace(/\n/g, '\n   ')}`)),
    publicBaseUrl: 'http://localhost:3100',
    log: () => {},
  });
  simulated.onCharge(async (charge) => {
    await service.handleChargeNotification({ provider: 'simulated', chargeId: charge.id, linkId: charge.linkId });
  });

  step(1, 'Omise has verified three merchants; one has not passed review');
  for (const m of await seedDemoMerchants(service, 'simulated')) {
    console.log(`   ${m.verified ? '✔' : '✘'} ${m.name} [${m.category}]`);
  }

  step(2, 'The user gives their agent a mandate (no card is shared with the agent)');
  const { mandate } = await seedDemoWallet(service);
  console.log(
    `   ${mandate.agentName}: ${baht(mandate.limits.perPurchase)} per purchase, ${baht(mandate.limits.daily!)}/day, ${baht(mandate.limits.monthly!)}/month, links live ${mandate.linkTtlSeconds / 60} min`
  );

  step(3, 'The agent asks to buy coffee beans; a single-use payment link goes to the user (Thai, via LINE in production)');
  const result = await service.requestPurchase(mandate, {
    merchantId: 'mch_demo_ratchada_roasters',
    items: [{ sku: 'RR-ARABICA-250', quantity: 2 }],
    purpose: 'กาแฟหมดแล้ว สั่งเมล็ดกาแฟสำหรับสัปดาห์หน้า (beans for next week)',
  });
  if (!result.ok) throw new Error('unexpected rejection');
  const purchase = result.purchase;
  console.log(`   → ${purchase.id}: ${purchase.status}, ${baht(purchase.amount)}`);

  step(4, 'The user pays the link with PromptPay: paying is the approval');
  await simulated.simulatePayment(purchase.link.id, { method: 'promptpay' });
  const paid = await service.getPurchase(purchase.id);
  console.log(`   → ${paid.status} · charge ${paid.payment?.chargeId} · ${paid.payment?.method}`);

  step(5, 'Guardrails: requests outside the mandate never reach the user');
  for (const [label, input] of [
    ['unverified merchant', { merchantId: 'mch_demo_unverified_gadgets', items: [{ sku: 'UG-EARBUDS', quantity: 1 }] }],
    ['over the per-purchase limit', { merchantId: 'mch_demo_sukhumvit_stationery', items: [{ sku: 'SS-USBC-HUB', quantity: 3 }] }],
  ] as const) {
    const r = await service.requestPurchase(mandate, { ...input, items: [...input.items], purpose: 'demo' });
    console.log(`   ✘ ${label}: ${r.ok ? 'allowed?!' : r.violations.map((v) => v.message).join(' | ')}`);
  }

  step(6, 'Requests awaiting approval reserve budget, so an agent cannot fan out to beat a limit');
  const trip = { merchantId: 'mch_demo_andaman_day_trips', items: [{ sku: 'AD-ISLAND-ADULT', quantity: 1 }], purpose: 'Island day trip on Saturday' };
  const first = await service.requestPurchase(mandate, trip);
  if (!first.ok) throw new Error('unexpected rejection');
  const again = await service.requestPurchase(mandate, { ...trip, purpose: 'A second ticket' });
  console.log(`   ✘ second ticket: ${again.ok ? 'allowed?!' : again.violations.map((v) => v.message).join(' | ')}`);
  const cancelled = await service.cancelPurchase(mandate, first.purchase.id);
  console.log(`   → the agent withdraws the first ticket: ${cancelled.id} ${cancelled.status}, link closed`);

  step(7, 'A bag arrived damaged: the agent files a refund request, the merchant refunds');
  await service.requestRefund(mandate, purchase.id, { reason: 'One bag arrived torn', amount: 39_000 });
  const refunded = await service.executeRefund(purchase.id);
  console.log(`   → ${refunded.status}, refunded ${baht(refunded.refundedAmount)}`);

  const budget = await service.getBudget(mandate);
  console.log(`\n   Budget left today: ${baht(budget.daily!.remaining)} · this month: ${baht(budget.monthly!.remaining)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
