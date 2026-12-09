import Omise from 'omise';
import type { Merchant } from '../types.js';
import {
  chargeMethod,
  normalizeChargeStatus,
  type CreateLinkInput,
  type CreatedLink,
  type PaymentLinkProvider,
  type ProviderCharge,
  type ProviderRefund,
} from './types.js';

/**
 * Thin client for the parts of the Omise core API (api.omise.co) used here.
 * Kept as an interface so tests can substitute a fake.
 */
export interface OmiseCoreClient {
  createLink(params: { amount: number; currency: string; title: string; description: string; multiple: boolean }): Promise<any>;
  retrieveLink(linkId: string): Promise<any>;
  retrieveCharge(chargeId: string): Promise<any>;
  createRefund(chargeId: string, amount: number): Promise<any>;
  /** DELETE /links/:id. Resolves false if the API refuses. */
  destroyLink(linkId: string): Promise<boolean>;
}

export function createOmiseCoreClient(secretKey: string, apiBase = 'https://api.omise.co'): OmiseCoreClient {
  const omise = Omise({ secretKey });
  const auth = `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`;
  return {
    createLink: (params) => omise.links.create(params),
    retrieveLink: (linkId) => omise.links.retrieve(linkId),
    retrieveCharge: (chargeId) => omise.charges.retrieve(chargeId),
    createRefund: (chargeId, amount) => omise.charges.createRefund(chargeId, { amount }),
    async destroyLink(linkId) {
      const res = await fetch(`${apiBase}/links/${encodeURIComponent(linkId)}`, {
        method: 'DELETE',
        headers: { Authorization: auth },
      });
      return res.ok;
    },
  };
}

const truncate = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export function toProviderCharge(raw: any): ProviderCharge {
  const link = raw?.link;
  return {
    id: String(raw.id),
    linkId: typeof link === 'string' ? link : link?.id ?? undefined,
    amount: Number(raw.amount),
    currency: String(raw.currency ?? '').toUpperCase(),
    status: normalizeChargeStatus(raw.status, raw.paid),
    paidAt: raw.paid_at ?? undefined,
    method: chargeMethod(raw),
    metadata: raw?.metadata && typeof raw.metadata === 'object' ? raw.metadata : undefined,
  };
}

/**
 * Payment links through the classic Omise Links API (POST /links).
 *
 * Verified against the omise-node SDK types: a link has amount, currency,
 * title, description, `multiple` (false = single use), `payment_uri`, and the
 * charges made through it. It has no expiry and no per-link webhook, so the
 * orchestrator enforces expiry itself, tries DELETE /links/:id, and refunds any
 * payment that still arrives after the request closed.
 */
export class OmiseLinksProvider implements PaymentLinkProvider {
  readonly kind = 'omise_links' as const;

  /**
   * @param clientFor resolves the Omise account to use for a merchant. As an
   * Omise product this is the merchant's own account; the MVP can point every
   * merchant at one test account.
   */
  constructor(private clientFor: (merchant: Merchant) => OmiseCoreClient) {}

  async createLink(input: CreateLinkInput): Promise<CreatedLink> {
    const link = await this.clientFor(input.merchant).createLink({
      amount: input.amount,
      currency: input.currency.toLowerCase(),
      title: truncate(input.title, 100),
      description: truncate(input.description, 255),
      multiple: false,
    });
    return { provider: this.kind, id: String(link.id), url: String(link.payment_uri), providerEnforcesExpiry: false };
  }

  async listLinkCharges(linkId: string, merchant: Merchant): Promise<ProviderCharge[]> {
    const link = await this.clientFor(merchant).retrieveLink(linkId);
    const charges: any[] = link?.charges?.data ?? [];
    // Charges listed under the link belong to it even if `link` is not expanded.
    return charges.map((c) => ({ ...toProviderCharge(c), linkId }));
  }

  async retrieveCharge(chargeId: string, merchant: Merchant): Promise<ProviderCharge> {
    return toProviderCharge(await this.clientFor(merchant).retrieveCharge(chargeId));
  }

  async disableLink(linkId: string, merchant: Merchant): Promise<boolean> {
    try {
      return await this.clientFor(merchant).destroyLink(linkId);
    } catch {
      return false;
    }
  }

  async refund(chargeId: string, amount: number, merchant: Merchant): Promise<ProviderRefund> {
    const refund = await this.clientFor(merchant).createRefund(chargeId, amount);
    return { id: String(refund.id), amount: Number(refund.amount) };
  }
}
