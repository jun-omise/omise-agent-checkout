import type { Currency, Merchant, ProviderKind } from '../types.js';

export interface CreateLinkInput {
  purchaseId: string;
  merchant: Merchant;
  amount: number;
  currency: Currency;
  /** Short title shown on the hosted payment page. */
  title: string;
  /** Longer description shown on the hosted payment page. */
  description: string;
  expiresAt: Date;
  /** Where the hosted page sends the user after paying (if supported). */
  returnUrl?: string;
  /** Per-link webhook (if supported). */
  webhookUrl?: string;
}

export interface CreatedLink {
  provider: ProviderKind;
  id: string;
  url: string;
  /**
   * Whether the provider itself stops accepting payment at expiresAt. When it
   * does not, the orchestrator enforces expiry and refunds late payments.
   */
  providerEnforcesExpiry: boolean;
}

export type ChargeStatus = 'successful' | 'failed' | 'pending' | 'expired' | 'reversed' | 'unknown';

/** The subset of an Omise charge the orchestrator relies on. */
export interface ProviderCharge {
  id: string;
  linkId?: string;
  amount: number;
  currency: string;
  status: ChargeStatus;
  paidAt?: string;
  /** e.g. promptpay, truemoney, mobile_banking_scb, card */
  method?: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderRefund {
  id: string;
  amount: number;
}

export interface PaymentLinkProvider {
  readonly kind: ProviderKind;
  createLink(input: CreateLinkInput): Promise<CreatedLink>;
  /** Charges made through a link. Used for polling and to reconcile webhooks. */
  listLinkCharges(linkId: string, merchant: Merchant): Promise<ProviderCharge[]>;
  /** Authoritative charge lookup. Webhook payloads are never trusted without it. */
  retrieveCharge(chargeId: string, merchant: Merchant): Promise<ProviderCharge>;
  /** Stop a link from accepting payments, where the product supports it. */
  disableLink(linkId: string, merchant: Merchant): Promise<boolean>;
  refund(chargeId: string, amount: number, merchant: Merchant): Promise<ProviderRefund>;
}

export function normalizeChargeStatus(status: unknown, paid?: unknown): ChargeStatus {
  switch (status) {
    case 'successful':
    case 'failed':
    case 'pending':
    case 'expired':
    case 'reversed':
      return status;
    default:
      return paid === true ? 'successful' : 'unknown';
  }
}

/** Best-effort payment method name from an Omise charge object. */
export function chargeMethod(raw: any): string | undefined {
  if (raw?.source?.type) return String(raw.source.type);
  if (raw?.card) return 'card';
  return undefined;
}

export class ProviderRegistry {
  private providers = new Map<ProviderKind, PaymentLinkProvider>();

  register(provider: PaymentLinkProvider): this {
    this.providers.set(provider.kind, provider);
    return this;
  }

  get(kind: ProviderKind): PaymentLinkProvider {
    const provider = this.providers.get(kind);
    if (!provider) throw new Error(`Payment link provider "${kind}" is not configured`);
    return provider;
  }

  has(kind: ProviderKind): boolean {
    return this.providers.has(kind);
  }

  kinds(): ProviderKind[] {
    return [...this.providers.keys()];
  }
}
