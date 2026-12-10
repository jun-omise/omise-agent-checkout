import type { MerchantCatalog } from './catalog.js';
import { KeyedMutex } from './mutex.js';
import type { Notifier, NotificationKind } from './notifier.js';
import { computeBudget, evaluatePurchase } from './policy.js';
import type { ProviderCharge, ProviderRegistry } from './providers/types.js';
import type { AgentLinksStore } from './store.js';
import type {
  BudgetSnapshot,
  LatePayment,
  Locale,
  Mandate,
  MerchantScope,
  Merchant,
  PaymentMethodType,
  PolicyViolation,
  Product,
  ProviderKind,
  PurchaseLineItem,
  PurchaseRequest,
  SpendingLimits,
  WalletUser,
} from './types.js';
import { AgentLinksError, hashToken, newId, newToken } from './util.js';

export interface AgentLinksServiceOptions {
  store: AgentLinksStore;
  providers: ProviderRegistry;
  notifier: Notifier;
  /** Public base URL of this server, for return URLs and per-link webhooks. */
  publicBaseUrl: string;
  clock?: () => Date;
  /** Smallest purchase accepted, in satang. Omise's minimum charge is ฿20. */
  minimumAmount?: number;
  /** How long closed requests whose link could not be disabled are polled for late payments. */
  latePaymentWatchDays?: number;
  log?: (message: string) => void;
}

export interface CreateUserInput {
  displayName: string;
  email?: string;
  lineUserId?: string;
  locale?: Locale;
}

export interface CreateMandateInput {
  agentName: string;
  description?: string;
  limits: SpendingLimits;
  merchants?: MerchantScope;
  maxPendingRequests?: number;
  linkTtlSeconds?: number;
  shareLinkWithAgent?: boolean;
  expiresAt?: string;
}

export interface RegisterMerchantInput {
  id?: string;
  name: string;
  description?: string;
  category: string;
  verified: boolean;
  website?: string;
  supportEmail?: string;
  paymentMethods: PaymentMethodType[];
  linkProvider: ProviderKind;
  linksPlusTemplateId?: string;
  agentRefundWindowDays?: number;
}

export interface PurchaseItemInput {
  sku: string;
  quantity: number;
}

export interface RequestPurchaseInput {
  merchantId: string;
  items: PurchaseItemInput[];
  purpose: string;
  idempotencyKey?: string;
}

export type RequestPurchaseResult =
  | { ok: true; purchase: PurchaseRequest; created: boolean; notifiedVia: string }
  | { ok: false; violations: PolicyViolation[]; budget: BudgetSnapshot };

export interface ChargeNotification {
  provider: ProviderKind;
  chargeId: string;
  /** Link the notification claims the charge belongs to. */
  linkId?: string;
  /** Purchase the notification was addressed to (per-link webhooks). */
  purchaseId?: string;
}

const MAX_QUANTITY = 99;
const MAX_ITEMS = 20;
const DEFAULT_LINK_TTL_SECONDS = 15 * 60;
const MIN_LINK_TTL_SECONDS = 2 * 60;
const MAX_LINK_TTL_SECONDS = 24 * 60 * 60;

/**
 * Orchestrates agent purchases: policy check → single-use payment link →
 * user notification → payment reconciliation → receipts and refunds.
 *
 * Concurrency: work on one purchase is serialised by purchase ID and purchase
 * creation by mandate ID, so a webhook and a status poll cannot both apply the
 * same charge, and parallel requests cannot overrun a spending limit.
 */
export class AgentLinksService {
  private store: AgentLinksStore;
  private providers: ProviderRegistry;
  private notifier: Notifier;
  private catalogs = new Map<string, MerchantCatalog>();
  private locks = new KeyedMutex();
  private clock: () => Date;
  private minimumAmount: number;
  private latePaymentWatchMs: number;
  private publicBaseUrl: string;
  private log: (message: string) => void;

  constructor(options: AgentLinksServiceOptions) {
    this.store = options.store;
    this.providers = options.providers;
    this.notifier = options.notifier;
    this.clock = options.clock ?? (() => new Date());
    this.minimumAmount = options.minimumAmount ?? 2000;
    this.latePaymentWatchMs = (options.latePaymentWatchDays ?? 7) * 86_400_000;
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/$/, '');
    this.log = options.log ?? ((message) => console.log(`[agent-links] ${message}`));
  }

  get notificationChannel(): string {
    return this.notifier.channel;
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  // ───────────────────────────── users ─────────────────────────────

  async createUser(input: CreateUserInput): Promise<{ user: WalletUser; userToken: string }> {
    if (!input.displayName?.trim()) throw new AgentLinksError(400, 'invalid_request', 'displayName is required');
    if (input.locale && !['th', 'en', 'ja'].includes(input.locale)) {
      throw new AgentLinksError(400, 'invalid_request', 'locale must be th, en or ja');
    }
    const user: WalletUser = {
      id: newId('usr'),
      displayName: input.displayName.trim(),
      email: input.email,
      lineUserId: input.lineUserId,
      locale: input.locale ?? 'th',
      createdAt: this.nowIso(),
    };
    const userToken = newToken('ulk');
    await this.store.saveUser(user, hashToken(userToken));
    return { user, userToken };
  }

  async authenticateUser(token: string): Promise<WalletUser | null> {
    return this.store.findUserByTokenHash(hashToken(token));
  }

  // ─────────────────────────── mandates ───────────────────────────

  async createMandate(
    userId: string,
    input: CreateMandateInput,
    options: { agentToken?: string } = {}
  ): Promise<{ mandate: Mandate; agentToken: string }> {
    const user = await this.store.getUser(userId);
    if (!user) throw new AgentLinksError(404, 'not_found', 'User not found');
    if (!input.agentName?.trim()) throw new AgentLinksError(400, 'invalid_request', 'agentName is required');

    const limits = input.limits;
    const positiveInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
    if (!limits || !positiveInt(limits.perPurchase)) {
      throw new AgentLinksError(400, 'invalid_request', 'limits.perPurchase must be a positive integer (satang)');
    }
    for (const key of ['daily', 'monthly', 'lifetime'] as const) {
      if (limits[key] !== undefined && !positiveInt(limits[key])) {
        throw new AgentLinksError(400, 'invalid_request', `limits.${key} must be a positive integer (satang)`);
      }
    }
    const merchants: MerchantScope = input.merchants ?? { mode: 'any_verified' };
    if (!['any_verified', 'allowlist'].includes(merchants.mode)) {
      throw new AgentLinksError(400, 'invalid_request', 'merchants.mode must be any_verified or allowlist');
    }
    if (merchants.mode === 'allowlist' && !merchants.merchantIds?.length) {
      throw new AgentLinksError(400, 'invalid_request', 'An allowlist mandate needs at least one merchant ID');
    }
    const ttl = input.linkTtlSeconds ?? DEFAULT_LINK_TTL_SECONDS;
    if (!Number.isInteger(ttl) || ttl < MIN_LINK_TTL_SECONDS || ttl > MAX_LINK_TTL_SECONDS) {
      throw new AgentLinksError(
        400,
        'invalid_request',
        `linkTtlSeconds must be between ${MIN_LINK_TTL_SECONDS} and ${MAX_LINK_TTL_SECONDS}`
      );
    }
    const maxPending = input.maxPendingRequests ?? 3;
    if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > 10) {
      throw new AgentLinksError(400, 'invalid_request', 'maxPendingRequests must be between 1 and 10');
    }
    if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) {
      throw new AgentLinksError(400, 'invalid_request', 'expiresAt must be an ISO 8601 timestamp');
    }

    const mandate: Mandate = {
      id: newId('mdt'),
      userId,
      agentName: input.agentName.trim(),
      description: input.description,
      currency: 'THB',
      limits: { ...limits },
      merchants: { ...merchants },
      approval: { mode: 'always' },
      maxPendingRequests: maxPending,
      linkTtlSeconds: ttl,
      shareLinkWithAgent: input.shareLinkWithAgent ?? true,
      status: 'active',
      expiresAt: input.expiresAt,
      createdAt: this.nowIso(),
    };
    const agentToken = options.agentToken ?? newToken('alk');
    await this.store.saveMandate(mandate, hashToken(agentToken));
    return { mandate, agentToken };
  }

  async authenticateAgent(token: string): Promise<Mandate | null> {
    return this.store.findMandateByAgentTokenHash(hashToken(token));
  }

  async listMandates(userId: string): Promise<Mandate[]> {
    return this.store.listMandatesByUser(userId);
  }

  /** Revokes a mandate and cancels its open purchase requests. */
  async revokeMandate(userId: string, mandateId: string): Promise<Mandate> {
    return this.locks.run(`mandate:${mandateId}`, async () => {
      const mandate = await this.store.getMandate(mandateId);
      if (!mandate || mandate.userId !== userId) throw new AgentLinksError(404, 'not_found', 'Mandate not found');
      if (mandate.status === 'revoked') return mandate;
      mandate.status = 'revoked';
      mandate.revokedAt = this.nowIso();
      await this.store.saveMandate(mandate);
      for (const p of await this.store.listPurchasesByMandate(mandateId)) {
        if (p.status !== 'awaiting_approval') continue;
        await this.locks.run(`purchase:${p.id}`, async () => {
          const fresh = await this.store.getPurchase(p.id);
          if (fresh?.status === 'awaiting_approval') await this.closeOpenPurchase(fresh, 'cancelled', 'mandate_revoked');
        });
      }
      return mandate;
    });
  }

  async getBudget(mandate: Mandate): Promise<BudgetSnapshot> {
    const purchases = await this.syncAll(await this.store.listPurchasesByMandate(mandate.id));
    return computeBudget(mandate, purchases, this.clock());
  }

  // ─────────────────────────── merchants ───────────────────────────

  async registerMerchant(input: RegisterMerchantInput, catalog?: MerchantCatalog): Promise<Merchant> {
    if (!input.name?.trim()) throw new AgentLinksError(400, 'invalid_request', 'name is required');
    if (!input.category?.trim()) throw new AgentLinksError(400, 'invalid_request', 'category is required');
    if (!this.providers.has(input.linkProvider)) {
      throw new AgentLinksError(400, 'invalid_request', `Link provider "${input.linkProvider}" is not configured`);
    }
    const existing = input.id ? await this.store.getMerchant(input.id) : null;
    const now = this.nowIso();
    const merchant: Merchant = {
      id: input.id ?? newId('mch'),
      name: input.name.trim(),
      description: input.description,
      category: input.category.trim(),
      country: 'TH',
      verified: Boolean(input.verified),
      verifiedAt: input.verified ? existing?.verifiedAt ?? now : undefined,
      website: input.website,
      supportEmail: input.supportEmail,
      paymentMethods: input.paymentMethods ?? [],
      linkProvider: input.linkProvider,
      linksPlusTemplateId: input.linksPlusTemplateId,
      agentRefundWindowDays: input.agentRefundWindowDays ?? 14,
      createdAt: existing?.createdAt ?? now,
    };
    await this.store.saveMerchant(merchant);
    if (catalog) this.catalogs.set(merchant.id, catalog);
    return merchant;
  }

  attachCatalog(merchantId: string, catalog: MerchantCatalog): void {
    this.catalogs.set(merchantId, catalog);
  }

  /** Merchants the mandate may buy from (verified, in scope, not blocked). */
  async listMerchantsForMandate(mandate: Mandate, query?: string): Promise<Merchant[]> {
    const q = query?.trim().toLowerCase();
    const blocked = new Set(mandate.merchants.blockedCategories ?? []);
    return (await this.store.listMerchants()).filter(
      (m) =>
        m.verified &&
        !blocked.has(m.category) &&
        (mandate.merchants.mode === 'any_verified' || (mandate.merchants.merchantIds ?? []).includes(m.id)) &&
        (!q || [m.name, m.description ?? '', m.category].some((f) => f.toLowerCase().includes(q)))
    );
  }

  async listAllMerchants(): Promise<Merchant[]> {
    return this.store.listMerchants();
  }

  async getMerchant(id: string): Promise<Merchant> {
    const merchant = await this.store.getMerchant(id);
    if (!merchant) throw new AgentLinksError(404, 'not_found', `Merchant ${id} not found`);
    return merchant;
  }

  async searchProducts(merchantId: string, query?: string, limit = 20): Promise<Product[]> {
    await this.getMerchant(merchantId);
    const catalog = this.catalogs.get(merchantId);
    if (!catalog) throw new AgentLinksError(409, 'catalog_unavailable', 'This merchant has no catalog connected');
    return catalog.search(query, Math.min(Math.max(limit, 1), 50));
  }

  // ─────────────────────────── purchases ───────────────────────────

  async requestPurchase(mandate: Mandate, input: RequestPurchaseInput): Promise<RequestPurchaseResult> {
    return this.locks.run(`mandate:${mandate.id}`, async () => {
      // Re-read: the mandate may have been revoked since the agent authenticated.
      const current = (await this.store.getMandate(mandate.id)) ?? mandate;

      if (input.idempotencyKey) {
        const existing = await this.store.findPurchaseByIdempotencyKey(current.id, input.idempotencyKey);
        if (existing) {
          return { ok: true, purchase: await this.syncPurchase(existing.id), created: false, notifiedVia: this.notifier.channel };
        }
      }
      if (!input.purpose?.trim()) {
        throw new AgentLinksError(400, 'invalid_request', 'purpose is required: say why you are buying this, for the user');
      }

      const merchant = await this.getMerchant(input.merchantId);
      const items = await this.priceItems(merchant, input.items);
      const amount = items.reduce((sum, i) => sum + i.amount, 0);
      if (amount < this.minimumAmount) {
        throw new AgentLinksError(422, 'amount_too_small', `The minimum purchase is ${this.minimumAmount} satang`);
      }

      const purchases = await this.syncAll(await this.store.listPurchasesByMandate(current.id));
      const now = this.clock();
      const decision = evaluatePurchase({ mandate: current, merchant, amount, currency: 'THB', purchases, now });
      if (!decision.allowed) {
        this.log(`policy rejected purchase for ${current.id}: ${decision.violations.map((v) => v.code).join(', ')}`);
        return { ok: false, violations: decision.violations, budget: decision.budget };
      }

      const user = await this.store.getUser(current.userId);
      if (!user) throw new AgentLinksError(500, 'internal_error', 'Mandate owner not found');

      const id = newId('pr');
      const expiresAt = new Date(now.getTime() + current.linkTtlSeconds * 1000);
      let link;
      try {
        link = await this.providers.get(merchant.linkProvider).createLink({
          purchaseId: id,
          merchant,
          amount,
          currency: 'THB',
          title: `${merchant.name}: ${items.map((i) => `${i.name} ×${i.quantity}`).join(', ')}`,
          description: `Requested by ${current.agentName} for ${user.displayName}. ${input.purpose.trim()} (ref ${id})`,
          expiresAt,
          returnUrl: `${this.publicBaseUrl}/purchases/${id}/complete`,
          webhookUrl: `${this.publicBaseUrl}/webhooks/links-plus/${id}`,
        });
      } catch (error: any) {
        // The Omise SDK rejects with plain { object: 'error', code, message } objects.
        this.log(`payment link creation failed for ${merchant.id}: ${error?.code ?? ''} ${error?.message ?? error}`);
        throw new AgentLinksError(
          502,
          'payment_link_failed',
          'Omise could not create the payment link. Nothing was sent to the user; retry with the same idempotency_key.'
        );
      }

      const purchase: PurchaseRequest = {
        id,
        mandateId: current.id,
        userId: current.userId,
        merchantId: merchant.id,
        merchantName: merchant.name,
        agentName: current.agentName,
        purpose: input.purpose.trim(),
        items,
        amount,
        currency: 'THB',
        status: 'awaiting_approval',
        idempotencyKey: input.idempotencyKey,
        link: { provider: link.provider, id: link.id, url: link.url, expiresAt: expiresAt.toISOString() },
        latePayments: [],
        refunds: [],
        refundedAmount: 0,
        events: [
          {
            at: now.toISOString(),
            type: 'requested',
            detail: { linkId: link.id, providerEnforcesExpiry: link.providerEnforcesExpiry },
          },
        ],
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      await this.store.savePurchase(purchase);
      await this.safeNotify('approval_requested', user, purchase);
      return { ok: true, purchase, created: true, notifiedVia: this.notifier.channel };
    });
  }

  /** Returns a purchase after reconciling it with the provider. */
  async getPurchase(id: string, scope: { mandateId?: string; userId?: string } = {}): Promise<PurchaseRequest> {
    await this.findScoped(id, scope);
    return this.syncPurchase(id);
  }

  async listPurchases(scope: { mandateId: string } | { userId: string }): Promise<PurchaseRequest[]> {
    const purchases =
      'mandateId' in scope
        ? await this.store.listPurchasesByMandate(scope.mandateId)
        : await this.store.listPurchasesByUser(scope.userId);
    return this.syncAll(purchases);
  }

  async cancelPurchase(mandate: Mandate, id: string): Promise<PurchaseRequest> {
    await this.findScoped(id, { mandateId: mandate.id });
    return this.locks.run(`purchase:${id}`, async () => {
      const purchase = await this.syncUnlocked(id);
      if (purchase.status !== 'awaiting_approval') {
        throw new AgentLinksError(
          409,
          'invalid_state',
          `Purchase is ${purchase.status}; only requests awaiting approval can be cancelled`
        );
      }
      return this.closeOpenPurchase(purchase, 'cancelled', 'agent');
    });
  }

  /**
   * Phase 1: agents file refund *requests*; the merchant (or Omise ops) decides
   * and executes them with executeRefund.
   */
  async requestRefund(mandate: Mandate, id: string, input: { reason: string; amount?: number }): Promise<PurchaseRequest> {
    await this.findScoped(id, { mandateId: mandate.id });
    return this.locks.run(`purchase:${id}`, async () => {
      const purchase = await this.syncUnlocked(id);
      if (!['paid', 'partially_refunded'].includes(purchase.status) || !purchase.payment) {
        throw new AgentLinksError(409, 'invalid_state', `Purchase is ${purchase.status}; only paid purchases can be refunded`);
      }
      if (!input.reason?.trim()) throw new AgentLinksError(400, 'invalid_request', 'reason is required');
      const merchant = await this.getMerchant(purchase.merchantId);
      const windowEnd = new Date(purchase.payment.paidAt).getTime() + merchant.agentRefundWindowDays * 86_400_000;
      if (this.clock().getTime() > windowEnd) {
        throw new AgentLinksError(
          409,
          'refund_window_closed',
          `${merchant.name} accepts agent refund requests for ${merchant.agentRefundWindowDays} days after payment`
        );
      }
      const refundable = purchase.payment.amount - purchase.refundedAmount;
      const amount = input.amount ?? refundable;
      if (!Number.isInteger(amount) || amount <= 0 || amount > refundable) {
        throw new AgentLinksError(400, 'invalid_request', `amount must be between 1 and ${refundable}`);
      }
      purchase.refunds.push({ requestedAt: this.nowIso(), requestedBy: 'agent', reason: input.reason.trim(), amount });
      purchase.status = 'refund_requested';
      this.addEvent(purchase, 'refund_requested', { amount, reason: input.reason.trim() });
      await this.store.savePurchase(purchase);
      this.log(`refund requested for ${purchase.id} (${amount} satang): ${input.reason.trim()}`);
      return purchase;
    });
  }

  /** Executes a refund (merchant / Omise ops). Defaults to the pending request. */
  async executeRefund(
    id: string,
    input: { amount?: number; reason?: string; by?: 'merchant' | 'admin' } = {}
  ): Promise<PurchaseRequest> {
    await this.findScoped(id, {});
    return this.locks.run(`purchase:${id}`, async () => {
      const purchase = await this.syncUnlocked(id);
      if (!purchase.payment || !['paid', 'partially_refunded', 'refund_requested'].includes(purchase.status)) {
        throw new AgentLinksError(409, 'invalid_state', `Purchase is ${purchase.status}; nothing to refund`);
      }
      const pending = [...purchase.refunds].reverse().find((r) => !r.refundId);
      const refundable = purchase.payment.amount - purchase.refundedAmount;
      const amount = input.amount ?? pending?.amount ?? refundable;
      if (!Number.isInteger(amount) || amount <= 0 || amount > refundable) {
        throw new AgentLinksError(400, 'invalid_request', `amount must be between 1 and ${refundable}`);
      }
      const merchant = await this.getMerchant(purchase.merchantId);
      const refund = await this.providers.get(purchase.link.provider).refund(purchase.payment.chargeId, amount, merchant);

      const now = this.nowIso();
      if (pending && pending.amount === amount) {
        pending.refundId = refund.id;
        pending.refundedAt = now;
      } else {
        purchase.refunds.push({
          requestedAt: now,
          requestedBy: input.by ?? 'merchant',
          reason: input.reason ?? 'Refund issued by merchant',
          amount,
          refundId: refund.id,
          refundedAt: now,
        });
      }
      purchase.refundedAmount += refund.amount;
      purchase.status = purchase.refundedAmount >= purchase.payment.amount ? 'refunded' : 'partially_refunded';
      this.addEvent(purchase, 'refunded', { refundId: refund.id, amount: refund.amount });
      await this.store.savePurchase(purchase);
      const user = await this.store.getUser(purchase.userId);
      if (user) await this.safeNotify('refunded', user, purchase);
      return purchase;
    });
  }

  // ─────────────────────── payment reconciliation ───────────────────────

  /**
   * Entry point for provider notifications (Omise webhook, Payment Links+
   * webhook, simulated payments). Notification bodies are untrusted: the charge
   * is re-fetched from the provider, and it is applied only if the provider
   * says it was paid through this purchase's link.
   */
  async handleChargeNotification(n: ChargeNotification): Promise<PurchaseRequest | null> {
    let purchase: PurchaseRequest | null = null;
    if (n.purchaseId) purchase = await this.store.getPurchase(n.purchaseId);
    else if (n.linkId) purchase = await this.store.findPurchaseByLink(n.provider, n.linkId);
    if (!purchase || purchase.link.provider !== n.provider) return null;

    const purchaseId = purchase.id;
    return this.locks.run(`purchase:${purchaseId}`, async () => {
      const fresh = await this.store.getPurchase(purchaseId);
      if (!fresh) return null;
      const merchant = await this.getMerchant(fresh.merchantId);
      let charge: ProviderCharge;
      try {
        charge = await this.providers.get(n.provider).retrieveCharge(n.chargeId, merchant);
      } catch (error: any) {
        // Forged or unknown charge ID (or a provider outage: polling catches up later).
        this.log(`ignoring notification for ${n.chargeId}: could not verify it with the provider (${error?.message ?? error})`);
        return fresh;
      }
      if (!this.chargeBelongsTo(charge, fresh)) {
        this.log(`ignoring charge ${n.chargeId}: the provider does not tie it to link ${fresh.link.id}`);
        return fresh;
      }
      return this.applyCharge(fresh, merchant, charge);
    });
  }

  /** Reconciles one purchase with the provider and applies expiry. */
  async syncPurchase(id: string): Promise<PurchaseRequest> {
    return this.locks.run(`purchase:${id}`, () => this.syncUnlocked(id));
  }

  /**
   * Expires overdue requests and, for links that could not be disabled, keeps
   * polling closed requests for late payments. Run periodically; in production
   * Omise webhooks deliver the same events sooner.
   */
  async sweep(): Promise<{ expired: number; latePaymentsChecked: number }> {
    let expired = 0;
    for (const p of await this.store.listPurchasesByStatus('awaiting_approval')) {
      if ((await this.syncPurchase(p.id)).status === 'expired') expired++;
    }
    let latePaymentsChecked = 0;
    const closed = [
      ...(await this.store.listPurchasesByStatus('expired')),
      ...(await this.store.listPurchasesByStatus('cancelled')),
    ];
    for (const p of closed) {
      const close = [...p.events].reverse().find((e) => e.type === p.status);
      const linkStillOpen = close?.detail?.linkDisabled === false;
      const recent = close && this.clock().getTime() - new Date(close.at).getTime() < this.latePaymentWatchMs;
      if (!linkStillOpen || !recent) continue;
      latePaymentsChecked++;
      await this.locks.run(`purchase:${p.id}`, async () => {
        const fresh = await this.store.getPurchase(p.id);
        if (fresh) await this.pollCharges(fresh);
      });
    }
    return { expired, latePaymentsChecked };
  }

  private async syncUnlocked(id: string): Promise<PurchaseRequest> {
    let purchase = await this.store.getPurchase(id);
    if (!purchase) throw new AgentLinksError(404, 'not_found', `Purchase ${id} not found`);
    if (purchase.status !== 'awaiting_approval') return purchase;
    purchase = await this.pollCharges(purchase);
    if (purchase.status === 'awaiting_approval' && new Date(purchase.link.expiresAt) <= this.clock()) {
      purchase = await this.closeOpenPurchase(purchase, 'expired', 'link_expired');
    }
    return purchase;
  }

  private async pollCharges(purchase: PurchaseRequest): Promise<PurchaseRequest> {
    const merchant = await this.getMerchant(purchase.merchantId);
    try {
      const charges = await this.providers.get(purchase.link.provider).listLinkCharges(purchase.link.id, merchant);
      for (const charge of charges) {
        if (this.chargeBelongsTo(charge, purchase)) purchase = await this.applyCharge(purchase, merchant, charge);
      }
    } catch (error: any) {
      this.log(`could not poll link ${purchase.link.id}: ${error.message}`);
    }
    return purchase;
  }

  private async syncAll(purchases: PurchaseRequest[]): Promise<PurchaseRequest[]> {
    const out: PurchaseRequest[] = [];
    for (const p of purchases) out.push(await this.syncPurchase(p.id));
    return out;
  }

  private async findScoped(id: string, scope: { mandateId?: string; userId?: string }): Promise<PurchaseRequest> {
    const purchase = await this.store.getPurchase(id);
    if (
      !purchase ||
      (scope.mandateId && purchase.mandateId !== scope.mandateId) ||
      (scope.userId && purchase.userId !== scope.userId)
    ) {
      throw new AgentLinksError(404, 'not_found', `Purchase ${id} not found`);
    }
    return purchase;
  }

  /**
   * A charge counts for a purchase only if the provider ties it to the
   * purchase's link, or (Payment Links+) carries the purchase ID in metadata.
   * Anything else in the merchant's account is never touched.
   */
  private chargeBelongsTo(charge: ProviderCharge, purchase: PurchaseRequest): boolean {
    if (charge.linkId) return charge.linkId === purchase.link.id;
    return charge.metadata?.purchase_id === purchase.id;
  }

  /** Caller must hold the purchase lock and have checked chargeBelongsTo. */
  private async applyCharge(purchase: PurchaseRequest, merchant: Merchant, charge: ProviderCharge): Promise<PurchaseRequest> {
    if (charge.status !== 'successful') {
      if (charge.status === 'failed' && !purchase.events.some((e) => e.detail?.chargeId === charge.id)) {
        this.addEvent(purchase, 'payment_failed', { chargeId: charge.id, method: charge.method });
        await this.store.savePurchase(purchase);
      }
      return purchase;
    }
    const known = purchase.payment?.chargeId === charge.id || purchase.latePayments.some((l) => l.chargeId === charge.id);
    if (known) return purchase;

    const matches = charge.amount === purchase.amount && charge.currency.toUpperCase() === purchase.currency;
    const paidAt = charge.paidAt ?? this.nowIso();
    const inTime = new Date(paidAt) <= new Date(purchase.link.expiresAt);

    if (purchase.status === 'awaiting_approval' && matches && inTime) {
      purchase.status = 'paid';
      purchase.payment = { chargeId: charge.id, amount: charge.amount, paidAt, method: charge.method };
      this.addEvent(purchase, 'paid', { chargeId: charge.id, method: charge.method });
      await this.store.savePurchase(purchase);
      const user = await this.store.getUser(purchase.userId);
      if (user) await this.safeNotify('paid', user, purchase);
      return purchase;
    }

    // Paid after expiry or cancellation, paid twice, or for the wrong amount:
    // the user did not approve this payment under the request, so refund it.
    const late: LatePayment = { chargeId: charge.id, amount: charge.amount, receivedAt: paidAt };
    try {
      late.refundId = (await this.providers.get(purchase.link.provider).refund(charge.id, charge.amount, merchant)).id;
    } catch (error: any) {
      late.refundError = error.message;
      this.log(`ALERT: could not auto-refund late payment ${charge.id} on ${purchase.id}: ${error.message}`);
    }
    if (purchase.status === 'awaiting_approval') {
      // Wrong amount on a live request: close it so the user is not charged twice.
      purchase.status = 'cancelled';
      this.addEvent(purchase, 'cancelled', { reason: 'amount_mismatch', linkDisabled: false });
    }
    purchase.latePayments.push(late);
    this.addEvent(purchase, 'late_payment', { chargeId: charge.id, refunded: Boolean(late.refundId), matches, inTime });
    await this.store.savePurchase(purchase);
    const user = await this.store.getUser(purchase.userId);
    if (user && late.refundId) await this.safeNotify('late_payment_refunded', user, purchase);
    return purchase;
  }

  /** Caller must hold the purchase lock. */
  private async closeOpenPurchase(
    purchase: PurchaseRequest,
    status: 'expired' | 'cancelled',
    reason: string
  ): Promise<PurchaseRequest> {
    const merchant = await this.getMerchant(purchase.merchantId);
    const linkDisabled = await this.providers
      .get(purchase.link.provider)
      .disableLink(purchase.link.id, merchant)
      .catch(() => false);
    purchase.status = status;
    this.addEvent(purchase, status, { reason, linkDisabled });
    await this.store.savePurchase(purchase);
    const user = await this.store.getUser(purchase.userId);
    if (user) await this.safeNotify(status, user, purchase);
    return purchase;
  }

  private async priceItems(merchant: Merchant, items: PurchaseItemInput[]): Promise<PurchaseLineItem[]> {
    if (!Array.isArray(items) || items.length === 0) {
      throw new AgentLinksError(400, 'invalid_request', 'items must contain at least one { sku, quantity }');
    }
    if (items.length > MAX_ITEMS) throw new AgentLinksError(400, 'invalid_request', `At most ${MAX_ITEMS} items`);
    const catalog = this.catalogs.get(merchant.id);
    if (!catalog) throw new AgentLinksError(409, 'catalog_unavailable', `${merchant.name} has no catalog connected`);

    const merged = new Map<string, number>();
    for (const item of items) {
      if (!item?.sku || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) {
        throw new AgentLinksError(400, 'invalid_request', `Each item needs a sku and a quantity from 1 to ${MAX_QUANTITY}`);
      }
      merged.set(item.sku, (merged.get(item.sku) ?? 0) + item.quantity);
    }

    const lines: PurchaseLineItem[] = [];
    for (const [sku, quantity] of merged) {
      if (quantity > MAX_QUANTITY) {
        throw new AgentLinksError(400, 'invalid_request', `Quantity of ${sku} exceeds ${MAX_QUANTITY}`);
      }
      const product = await catalog.getBySku(sku);
      if (!product) throw new AgentLinksError(422, 'unknown_sku', `${merchant.name} has no product with SKU ${sku}`);
      if (!product.inStock) throw new AgentLinksError(422, 'out_of_stock', `${product.name} is out of stock`);
      if (product.currency !== 'THB') throw new AgentLinksError(422, 'currency_mismatch', `${product.name} is not priced in THB`);
      lines.push({ sku, name: product.name, unitPrice: product.price, quantity, amount: product.price * quantity });
    }
    return lines;
  }

  private addEvent(purchase: PurchaseRequest, type: string, detail?: Record<string, unknown>): void {
    const at = this.nowIso();
    purchase.events.push({ at, type, detail });
    purchase.updatedAt = at;
  }

  private async safeNotify(kind: NotificationKind, user: WalletUser, purchase: PurchaseRequest): Promise<void> {
    try {
      await this.notifier.notify({ kind, user, purchase });
    } catch (error: any) {
      this.log(`notification ${kind} for ${purchase.id} failed: ${error.message}`);
    }
  }
}
