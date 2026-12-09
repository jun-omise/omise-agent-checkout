import type { Merchant } from '../types.js';
import { toProviderCharge, type OmiseCoreClient } from './omise-links.js';
import type { CreateLinkInput, CreatedLink, PaymentLinkProvider, ProviderCharge, ProviderRefund } from './types.js';

/**
 * Payment Links+ adapter.
 *
 * ┌───────────────────────────────────────────────────────────────────────┐
 * │ ASSUMED CONTRACT — confirm with the Payment Links+ team before use.     │
 * │ Known from public docs (docs.omise.co/payment-links-apis):            │
 * │  - separate host (linksplus-api.omise.co) and API key                 │
 * │  - POST /external/links creates a link from a template_id             │
 * │  - links have state (active|pending|disabled|expired|used), expiry,   │
 * │    returnUrl and custom_webhook; active/pending links can be disabled │
 * │ Not confirmed (marked ASSUMPTION below):                              │
 * │  - auth header format                                                 │
 * │  - whether amount/title/description can be set per link               │
 * │  - response field holding the payment page URL                        │
 * │  - disable endpoint path, webhook payload, charges on a link          │
 * └───────────────────────────────────────────────────────────────────────┘
 *
 * Charges made through a Payment Links+ page land in the merchant's Omise
 * account, so charge lookup and refunds go through the core API.
 */
export const LINKS_PLUS_ENDPOINTS = {
  create: () => '/external/links',
  retrieve: (id: string) => `/external/links/${encodeURIComponent(id)}`,
  // ASSUMPTION: path and method of "disable link".
  disable: (id: string) => `/external/links/${encodeURIComponent(id)}/disable`,
};

export interface LinksPlusConfig {
  baseUrl: string;
  apiKey: string;
  /** ASSUMPTION: Authorization: Bearer <key>. Override if the API differs. */
  authHeader?: string;
  authScheme?: string;
  defaultTemplateId?: string;
  core: (merchant: Merchant) => OmiseCoreClient;
  fetchImpl?: typeof fetch;
}

export class LinksPlusProvider implements PaymentLinkProvider {
  readonly kind = 'links_plus' as const;
  private fetchImpl: typeof fetch;

  constructor(private config: LinksPlusConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async createLink(input: CreateLinkInput): Promise<CreatedLink> {
    const templateId = input.merchant.linksPlusTemplateId ?? this.config.defaultTemplateId;
    if (!templateId) throw new Error(`Merchant ${input.merchant.id} has no Payment Links+ template`);

    const body = {
      template_id: templateId,
      // ASSUMPTION: per-link amount and text override the template's.
      amount: input.amount,
      currency: input.currency,
      title: input.title,
      description: input.description,
      expiry: input.expiresAt.toISOString(),
      returnUrl: input.returnUrl,
      custom_webhook: input.webhookUrl,
      metadata: { purchase_id: input.purchaseId, channel: 'agent_links_plus' },
    };
    const res = await this.request('POST', LINKS_PLUS_ENDPOINTS.create(), body);
    const link = res?.data ?? res;
    const id = link?.id ?? link?.link_id;
    // ASSUMPTION: the payment page URL is in one of these fields.
    const url = link?.url ?? link?.link_url ?? link?.payment_url ?? link?.short_url;
    if (!id || !url) throw new Error('Unexpected Payment Links+ response: missing link id or URL');
    return { provider: this.kind, id: String(id), url: String(url), providerEnforcesExpiry: Boolean(link?.expiry) };
  }

  async listLinkCharges(linkId: string, merchant: Merchant): Promise<ProviderCharge[]> {
    const res = await this.request('GET', LINKS_PLUS_ENDPOINTS.retrieve(linkId));
    const link = res?.data ?? res;
    // ASSUMPTION: a link exposes the charges paid through it; if not, the
    // orchestrator relies on the per-link webhook instead.
    const charges: any[] = link?.charges?.data ?? link?.charges ?? [];
    if (!Array.isArray(charges)) return [];
    return charges.map((c) => ({ ...toProviderCharge(c), linkId }));
  }

  async retrieveCharge(chargeId: string, merchant: Merchant): Promise<ProviderCharge> {
    return toProviderCharge(await this.config.core(merchant).retrieveCharge(chargeId));
  }

  async disableLink(linkId: string): Promise<boolean> {
    try {
      await this.request('POST', LINKS_PLUS_ENDPOINTS.disable(linkId));
      return true;
    } catch {
      return false;
    }
  }

  async refund(chargeId: string, amount: number, merchant: Merchant): Promise<ProviderRefund> {
    const refund = await this.config.core(merchant).createRefund(chargeId, amount);
    return { id: String(refund.id), amount: Number(refund.amount) };
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const header = this.config.authHeader ?? 'Authorization';
    const scheme = this.config.authScheme ?? 'Bearer';
    const res = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
      method,
      headers: {
        [header]: scheme ? `${scheme} ${this.config.apiKey}` : this.config.apiKey,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Payment Links+ ${method} ${path} failed with ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }
}
