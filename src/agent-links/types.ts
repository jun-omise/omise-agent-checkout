/**
 * Omise Agent Links+ — core domain types.
 *
 * Model in one paragraph: a user grants an AI agent a *mandate* (spending
 * rules). The agent never receives payment credentials. When it wants to buy
 * something from a verified Omise merchant it files a *purchase request*; if the
 * request is inside the mandate, a single-use, time-limited Omise payment link is
 * created and sent to the user. The user paying that link (PromptPay,
 * TrueMoney, mobile banking, card + 3DS, ...) *is* the approval.
 *
 * All amounts are integers in the currency's smallest unit (satang for THB).
 */

export type Currency = 'THB';

export type Locale = 'th' | 'en' | 'ja';

export type ProviderKind = 'omise_links' | 'links_plus' | 'simulated';

export interface WalletUser {
  id: string;
  displayName: string;
  email?: string;
  /** LINE user ID used to push approval requests (Messaging API). */
  lineUserId?: string;
  locale: Locale;
  createdAt: string;
}

export interface SpendingLimits {
  /** Maximum amount of a single purchase. Required. */
  perPurchase: number;
  /** Rolling calendar-day cap (Asia/Bangkok). */
  daily?: number;
  /** Calendar-month cap (Asia/Bangkok). */
  monthly?: number;
  /** Cap over the whole life of the mandate. */
  lifetime?: number;
}

export interface MerchantScope {
  /**
   * any_verified: any merchant Omise has verified.
   * allowlist: only the listed merchant IDs (they must still be verified).
   */
  mode: 'any_verified' | 'allowlist';
  merchantIds?: string[];
  /** Merchant categories this agent may never buy from. */
  blockedCategories?: string[];
}

/**
 * Phase 1 supports only `always`: every purchase is approved by the human
 * paying the link. The field exists so policy-based auto-approval can be added
 * later without a data migration.
 */
export interface ApprovalRule {
  mode: 'always';
}

export type MandateStatus = 'active' | 'revoked';

export interface Mandate {
  id: string;
  userId: string;
  /** Display name of the agent, shown to the user in every approval request. */
  agentName: string;
  description?: string;
  currency: Currency;
  limits: SpendingLimits;
  merchants: MerchantScope;
  approval: ApprovalRule;
  /** Purchase requests that may wait for approval at the same time. */
  maxPendingRequests: number;
  /** Lifetime of each payment link, in seconds. */
  linkTtlSeconds: number;
  /**
   * Whether the agent may see the payment link URL (e.g. to show it in chat).
   * Paying the link only ever sends money to the verified merchant.
   */
  shareLinkWithAgent: boolean;
  status: MandateStatus;
  expiresAt?: string;
  createdAt: string;
  revokedAt?: string;
}

export type PaymentMethodType =
  | 'card'
  | 'promptpay'
  | 'truemoney'
  | 'mobile_banking'
  | 'internet_banking'
  | 'installment'
  | 'rabbit_linepay'
  | 'other';

export interface Merchant {
  id: string;
  name: string;
  description?: string;
  /** Free-form category such as food_and_beverage, office_supplies, travel. */
  category: string;
  country: 'TH';
  /** Set by Omise after merchant review. Unverified merchants cannot be paid. */
  verified: boolean;
  verifiedAt?: string;
  website?: string;
  supportEmail?: string;
  paymentMethods: PaymentMethodType[];
  /** Which link product creates this merchant's payment links. */
  linkProvider: ProviderKind;
  /** Payment Links+ template to create links from, when linkProvider is links_plus. */
  linksPlusTemplateId?: string;
  /** Days after payment during which the agent may file a refund request. */
  agentRefundWindowDays: number;
  createdAt: string;
}

export interface Product {
  sku: string;
  name: string;
  description?: string;
  /** Unit price in the smallest currency unit. */
  price: number;
  currency: Currency;
  category?: string;
  inStock: boolean;
}

export interface PurchaseLineItem {
  sku: string;
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
}

export type PurchaseStatus =
  | 'awaiting_approval'
  | 'paid'
  | 'expired'
  | 'cancelled'
  | 'refund_requested'
  | 'refunded'
  | 'partially_refunded';

export interface PaymentLinkRef {
  provider: ProviderKind;
  id: string;
  url: string;
  expiresAt: string;
}

export interface PaymentRecord {
  chargeId: string;
  amount: number;
  paidAt: string;
  /** Payment method reported by Omise, e.g. promptpay, truemoney, card. */
  method?: string;
}

export interface LatePayment {
  chargeId: string;
  amount: number;
  receivedAt: string;
  refundId?: string;
  refundError?: string;
}

export interface RefundRecord {
  requestedAt: string;
  requestedBy: 'agent' | 'merchant' | 'admin';
  reason: string;
  amount: number;
  refundId?: string;
  refundedAt?: string;
}

export interface PurchaseEvent {
  at: string;
  type: string;
  detail?: Record<string, unknown>;
}

export interface PurchaseRequest {
  id: string;
  mandateId: string;
  userId: string;
  merchantId: string;
  merchantName: string;
  agentName: string;
  /** Why the agent is buying this, in the agent's words. Shown to the user. */
  purpose: string;
  items: PurchaseLineItem[];
  amount: number;
  currency: Currency;
  status: PurchaseStatus;
  idempotencyKey?: string;
  link: PaymentLinkRef;
  payment?: PaymentRecord;
  /** Payments received after the request closed; refunded automatically. */
  latePayments: LatePayment[];
  refunds: RefundRecord[];
  refundedAmount: number;
  events: PurchaseEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface PolicyViolation {
  code:
    | 'mandate_revoked'
    | 'mandate_expired'
    | 'currency_mismatch'
    | 'amount_invalid'
    | 'merchant_not_verified'
    | 'merchant_not_allowed'
    | 'merchant_category_blocked'
    | 'per_purchase_limit'
    | 'daily_limit'
    | 'monthly_limit'
    | 'lifetime_limit'
    | 'too_many_pending';
  message: string;
}

export interface BudgetWindow {
  limit: number;
  /** Paid, net of refunds. */
  spent: number;
  /** Held by requests still awaiting approval. */
  reserved: number;
  remaining: number;
}

export interface BudgetSnapshot {
  currency: Currency;
  perPurchase: number;
  daily?: BudgetWindow;
  monthly?: BudgetWindow;
  lifetime?: BudgetWindow;
  pendingRequests: number;
  maxPendingRequests: number;
}

export interface PolicyDecision {
  allowed: boolean;
  violations: PolicyViolation[];
  budget: BudgetSnapshot;
}
