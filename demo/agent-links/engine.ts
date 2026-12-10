/**
 * The real Agent Links+ engine, running in the browser for the demo.
 *
 * Everything here calls the same code as the server (policy, service,
 * simulator, notification copy, serializers). Tool results are the exact JSON
 * the MCP server returns; only the agent's dialogue in the demo is scripted.
 */
import { renderNotification, type NotificationKind, type Notifier, type RenderedNotification } from '../../src/agent-links/notifier.js';
import { evaluatePurchase } from '../../src/agent-links/policy.js';
import { SimulatedProvider, type SimulatedLink } from '../../src/agent-links/providers/simulated.js';
import { ProviderRegistry } from '../../src/agent-links/providers/types.js';
import { seedDemoMerchants, seedDemoWallet } from '../../src/agent-links/seed.js';
import {
  serializeBudget,
  serializeMandate,
  serializeMerchant,
  serializeProduct,
  serializePurchase,
} from '../../src/agent-links/serialize.js';
import { AgentLinksService } from '../../src/agent-links/service.js';
import { InMemoryAgentLinksStore } from '../../src/agent-links/store.js';
import type {
  BudgetSnapshot,
  Locale,
  Mandate,
  Merchant,
  PolicyDecision,
  PurchaseRequest,
  WalletUser,
} from '../../src/agent-links/types.js';
import { AgentLinksError } from '../../src/agent-links/util.js';

export type EngineEvent =
  | { type: 'notification'; kind: NotificationKind; message: RenderedNotification; purchase: PurchaseRequest }
  | { type: 'webhook'; chargeId: string; linkId?: string; forged?: boolean }
  | { type: 'verified'; chargeId: string; purchaseId: string; status: string; outcome: 'paid' | 'late_refunded' | 'ignored' | 'duplicate' }
  | { type: 'log'; text: string };

export interface ToolOutcome {
  isError: boolean;
  result: any;
}

export interface PolicyPreview {
  merchant: Merchant;
  amount: number;
  decision: PolicyDecision;
}

const PAY_BASE = 'https://pay.demo.local';

export class DemoEngine {
  private offset = 0;
  readonly now = () => new Date(Date.now() + this.offset);
  private listeners: Array<(e: EngineEvent) => void> = [];
  store!: InMemoryAgentLinksStore;
  simulated!: SimulatedProvider;
  service!: AgentLinksService;
  mandate!: Mandate;
  user!: WalletUser;

  static async create(options: { locale: Locale; linksCanBeClosed: boolean }): Promise<DemoEngine> {
    const engine = new DemoEngine();
    await engine.init(options);
    return engine;
  }

  private async init(options: { locale: Locale; linksCanBeClosed: boolean }) {
    this.store = new InMemoryAgentLinksStore();
    this.simulated = new SimulatedProvider({ baseUrl: PAY_BASE, supportsDisable: options.linksCanBeClosed, now: this.now });
    const notifier: Notifier = {
      channel: 'line',
      notify: async (n) => {
        this.emit({ type: 'notification', kind: n.kind, message: renderNotification(n, this.now()), purchase: structuredClone(n.purchase) });
      },
    };
    this.service = new AgentLinksService({
      store: this.store,
      providers: new ProviderRegistry().register(this.simulated),
      notifier,
      publicBaseUrl: 'https://agent-links.demo.local',
      clock: this.now,
      log: (text) => this.emit({ type: 'log', text }),
    });
    this.simulated.onCharge(async (charge) => {
      await this.deliverWebhook(charge.id, charge.linkId);
    });
    await seedDemoMerchants(this.service, 'simulated');
    const wallet = await seedDemoWallet(this.service);
    this.user = { ...wallet.user, locale: options.locale };
    await this.store.saveUser(this.user);
    this.mandate = wallet.mandate;
  }

  on(listener: (e: EngineEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private emit(event: EngineEvent) {
    for (const l of this.listeners) l(event);
  }

  /** An Omise webhook arrives. Its body is untrusted; the service verifies it. */
  async deliverWebhook(chargeId: string, linkId?: string, purchaseId?: string, forged = false) {
    this.emit({ type: 'webhook', chargeId, linkId, forged });
    const before = purchaseId
      ? await this.store.getPurchase(purchaseId)
      : linkId
        ? await this.store.findPurchaseByLink('simulated', linkId)
        : null;
    const after = await this.service.handleChargeNotification({ provider: 'simulated', chargeId, linkId, purchaseId });
    if (!after) return;
    let outcome: 'paid' | 'late_refunded' | 'ignored' | 'duplicate' = 'ignored';
    if (after.payment?.chargeId === chargeId) outcome = before?.payment?.chargeId === chargeId ? 'duplicate' : 'paid';
    else if (after.latePayments.some((l) => l.chargeId === chargeId)) outcome = 'late_refunded';
    this.emit({ type: 'verified', chargeId, purchaseId: after.id, status: after.status, outcome });
  }

  private agentView() {
    return { includeLinkUrl: this.mandate.shareLinkWithAgent, notificationChannel: 'line' };
  }

  /** Same JSON as the MCP tools of the same names. */
  async tool(name: string, args: Record<string, any> = {}): Promise<ToolOutcome> {
    try {
      return { isError: false, result: await this.runTool(name, args) };
    } catch (error) {
      if (error instanceof AgentLinksError) {
        return { isError: true, result: { code: error.code, message: error.message } };
      }
      return { isError: true, result: { message: (error as Error).message } };
    }
  }

  private async runTool(name: string, a: Record<string, any>): Promise<unknown> {
    const s = this.service;
    const m = (await this.store.getMandate(this.mandate.id))!;
    switch (name) {
      case 'get_spending_mandate':
        return { mandate: serializeMandate(m), budget: serializeBudget(await s.getBudget(m)) };
      case 'search_merchants':
        return { object: 'list', data: (await s.listMerchantsForMandate(m, a.query)).map((x) => serializeMerchant(x)) };
      case 'search_products':
        return { object: 'list', data: (await s.searchProducts(a.merchant_id, a.query, a.limit)).map(serializeProduct) };
      case 'request_purchase': {
        const r = await s.requestPurchase(m, {
          merchantId: a.merchant_id,
          items: a.items,
          purpose: a.purpose,
          idempotencyKey: a.idempotency_key,
        });
        if (r.ok) return serializePurchase(r.purchase, this.agentView());
        return {
          result: 'rejected_by_mandate',
          sent_to_user: false,
          violations: r.violations,
          budget: serializeBudget(r.budget),
          next_step:
            'Explain to the user why this purchase is outside their mandate. Do not split it to get around a limit; the user can change the mandate in their wallet.',
        };
      }
      case 'get_purchase_status':
        return serializePurchase(await s.getPurchase(a.purchase_id, { mandateId: m.id }), this.agentView());
      case 'list_purchases':
        return { object: 'list', data: (await s.listPurchases({ mandateId: m.id })).map((p) => serializePurchase(p, this.agentView())) };
      case 'cancel_purchase':
        return serializePurchase(await s.cancelPurchase(m, a.purchase_id), this.agentView());
      case 'request_refund':
        return serializePurchase(await s.requestRefund(m, a.purchase_id, { reason: a.reason, amount: a.amount }), this.agentView());
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  /** What the policy engine sees for a prospective request (same inputs as requestPurchase). */
  async preview(merchantId: string, items: Array<{ sku: string; quantity: number }>): Promise<PolicyPreview> {
    const merchant = await this.service.getMerchant(merchantId);
    const catalog = await this.service.searchProducts(merchantId, undefined, 50);
    const amount = items.reduce((sum, i) => sum + (catalog.find((p) => p.sku === i.sku)?.price ?? 0) * i.quantity, 0);
    const mandate = (await this.store.getMandate(this.mandate.id))!;
    const purchases = await this.service.listPurchases({ mandateId: mandate.id });
    const decision = evaluatePurchase({ mandate, merchant, amount, currency: 'THB', purchases, now: this.now() });
    return { merchant, amount, decision };
  }

  async budget(): Promise<BudgetSnapshot> {
    const m = (await this.store.getMandate(this.mandate.id))!;
    return this.service.getBudget(m);
  }

  async purchases(): Promise<PurchaseRequest[]> {
    return this.service.listPurchases({ mandateId: this.mandate.id });
  }

  link(linkId: string): SimulatedLink | undefined {
    return this.simulated.getLink(linkId);
  }

  /** The user pays on the hosted page. */
  async pay(linkId: string, method: string) {
    return this.simulated.simulatePayment(linkId, { method });
  }

  /** A forged webhook claiming a payment that Omise has no record of. */
  async forgeWebhook(purchaseId: string) {
    await this.deliverWebhook('chrg_forged_8f2c1a', undefined, purchaseId, true);
  }

  async merchantRefund(purchaseId: string) {
    return this.service.executeRefund(purchaseId, { by: 'merchant' });
  }

  /** Moves the engine clock forward and runs the periodic sweep. */
  async advance(ms: number) {
    this.offset += ms;
    return this.service.sweep();
  }
}
