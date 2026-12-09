import { newId } from '../util.js';
import type { CreateLinkInput, CreatedLink, PaymentLinkProvider, ProviderCharge, ProviderRefund } from './types.js';

export interface SimulatedLink {
  id: string;
  url: string;
  input: Omit<CreateLinkInput, 'merchant'> & { merchantName: string; merchantId: string };
  disabled: boolean;
  charges: ProviderCharge[];
  refunds: ProviderRefund[];
}

export type SimulatedChargeListener = (charge: ProviderCharge) => Promise<void> | void;

export interface SimulatedProviderOptions {
  /** Base URL of the server hosting /simulate/pay/:linkId */
  baseUrl: string;
  /** Mirror the classic Links API, where links cannot be disabled. Default true. */
  supportsDisable?: boolean;
  now?: () => Date;
}

/**
 * Local stand-in for an Omise hosted payment link, for demos and tests without
 * Omise credentials. Like the classic Links API it does not expire links on its
 * own; unlike it, payments are simulated by POSTing to /simulate/pay/:linkId.
 */
export class SimulatedProvider implements PaymentLinkProvider {
  readonly kind = 'simulated' as const;
  private links = new Map<string, SimulatedLink>();
  private charges = new Map<string, ProviderCharge>();
  private listeners: SimulatedChargeListener[] = [];

  constructor(private options: SimulatedProviderOptions) {}

  /** Called for every simulated charge, the way an Omise webhook would be. */
  onCharge(listener: SimulatedChargeListener): void {
    this.listeners.push(listener);
  }

  getLink(linkId: string): SimulatedLink | undefined {
    return this.links.get(linkId);
  }

  async createLink(input: CreateLinkInput): Promise<CreatedLink> {
    const id = newId('link_sim');
    const url = `${this.options.baseUrl.replace(/\/$/, '')}/simulate/pay/${id}`;
    const { merchant, ...rest } = input;
    this.links.set(id, {
      id,
      url,
      input: { ...rest, merchantName: merchant.name, merchantId: merchant.id },
      disabled: false,
      charges: [],
      refunds: [],
    });
    return { provider: this.kind, id, url, providerEnforcesExpiry: false };
  }

  /**
   * Simulates the user paying the link. Throws if the link is unknown,
   * disabled, or already paid (single use).
   */
  async simulatePayment(
    linkId: string,
    options: { method?: string; outcome?: 'successful' | 'failed' } = {}
  ): Promise<ProviderCharge> {
    const link = this.links.get(linkId);
    if (!link) throw new Error('Unknown payment link');
    if (link.disabled) throw new Error('This payment link has been disabled');
    if (link.charges.some((c) => c.status === 'successful')) throw new Error('This payment link has already been paid');

    const now = (this.options.now ?? (() => new Date()))();
    const outcome = options.outcome ?? 'successful';
    const charge: ProviderCharge = {
      id: newId('chrg_sim'),
      linkId,
      amount: link.input.amount,
      currency: link.input.currency,
      status: outcome,
      paidAt: outcome === 'successful' ? now.toISOString() : undefined,
      method: options.method ?? 'promptpay',
    };
    link.charges.push(charge);
    this.charges.set(charge.id, charge);
    for (const listener of this.listeners) await listener({ ...charge });
    return { ...charge };
  }

  async listLinkCharges(linkId: string): Promise<ProviderCharge[]> {
    return (this.links.get(linkId)?.charges ?? []).map((c) => ({ ...c }));
  }

  async retrieveCharge(chargeId: string): Promise<ProviderCharge> {
    const charge = this.charges.get(chargeId);
    if (!charge) throw new Error(`Charge ${chargeId} not found`);
    return { ...charge };
  }

  async disableLink(linkId: string): Promise<boolean> {
    const link = this.links.get(linkId);
    if (!link || this.options.supportsDisable === false) return false;
    link.disabled = true;
    return true;
  }

  async refund(chargeId: string, amount: number): Promise<ProviderRefund> {
    const charge = this.charges.get(chargeId);
    if (!charge || charge.status !== 'successful') throw new Error(`Charge ${chargeId} cannot be refunded`);
    const link = charge.linkId ? this.links.get(charge.linkId) : undefined;
    const alreadyRefunded = (link?.refunds ?? []).reduce((sum, r) => sum + r.amount, 0);
    if (alreadyRefunded + amount > charge.amount) throw new Error('Refund exceeds the charge amount');
    const refund = { id: newId('rfnd_sim'), amount };
    link?.refunds.push(refund);
    return { ...refund };
  }
}
