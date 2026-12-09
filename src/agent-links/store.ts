import type { Mandate, Merchant, PurchaseRequest, PurchaseStatus, ProviderKind, WalletUser } from './types.js';

/**
 * Persistence boundary. The MVP ships an in-memory implementation; a MongoDB or
 * PostgreSQL implementation only has to satisfy this interface.
 *
 * Implementations must return copies (or treat stored objects as immutable) so
 * callers cannot mutate state without calling a save method.
 */
export interface AgentLinksStore {
  saveUser(user: WalletUser, tokenHash?: string): Promise<void>;
  getUser(id: string): Promise<WalletUser | null>;
  findUserByTokenHash(tokenHash: string): Promise<WalletUser | null>;

  saveMandate(mandate: Mandate, agentTokenHash?: string): Promise<void>;
  getMandate(id: string): Promise<Mandate | null>;
  findMandateByAgentTokenHash(tokenHash: string): Promise<Mandate | null>;
  listMandatesByUser(userId: string): Promise<Mandate[]>;

  saveMerchant(merchant: Merchant): Promise<void>;
  getMerchant(id: string): Promise<Merchant | null>;
  listMerchants(): Promise<Merchant[]>;

  savePurchase(purchase: PurchaseRequest): Promise<void>;
  getPurchase(id: string): Promise<PurchaseRequest | null>;
  findPurchaseByLink(provider: ProviderKind, linkId: string): Promise<PurchaseRequest | null>;
  findPurchaseByIdempotencyKey(mandateId: string, key: string): Promise<PurchaseRequest | null>;
  listPurchasesByMandate(mandateId: string): Promise<PurchaseRequest[]>;
  listPurchasesByUser(userId: string): Promise<PurchaseRequest[]>;
  listPurchasesByStatus(status: PurchaseStatus): Promise<PurchaseRequest[]>;
}

const clone = <T>(value: T): T => structuredClone(value);

export class InMemoryAgentLinksStore implements AgentLinksStore {
  private users = new Map<string, WalletUser>();
  private userTokens = new Map<string, string>();
  private mandates = new Map<string, Mandate>();
  private agentTokens = new Map<string, string>();
  private merchants = new Map<string, Merchant>();
  private purchases = new Map<string, PurchaseRequest>();

  async saveUser(user: WalletUser, tokenHash?: string): Promise<void> {
    this.users.set(user.id, clone(user));
    if (tokenHash) this.userTokens.set(tokenHash, user.id);
  }

  async getUser(id: string): Promise<WalletUser | null> {
    const user = this.users.get(id);
    return user ? clone(user) : null;
  }

  async findUserByTokenHash(tokenHash: string): Promise<WalletUser | null> {
    const id = this.userTokens.get(tokenHash);
    return id ? this.getUser(id) : null;
  }

  async saveMandate(mandate: Mandate, agentTokenHash?: string): Promise<void> {
    this.mandates.set(mandate.id, clone(mandate));
    if (agentTokenHash) this.agentTokens.set(agentTokenHash, mandate.id);
  }

  async getMandate(id: string): Promise<Mandate | null> {
    const mandate = this.mandates.get(id);
    return mandate ? clone(mandate) : null;
  }

  async findMandateByAgentTokenHash(tokenHash: string): Promise<Mandate | null> {
    const id = this.agentTokens.get(tokenHash);
    return id ? this.getMandate(id) : null;
  }

  async listMandatesByUser(userId: string): Promise<Mandate[]> {
    return [...this.mandates.values()].filter((m) => m.userId === userId).map(clone);
  }

  async saveMerchant(merchant: Merchant): Promise<void> {
    this.merchants.set(merchant.id, clone(merchant));
  }

  async getMerchant(id: string): Promise<Merchant | null> {
    const merchant = this.merchants.get(id);
    return merchant ? clone(merchant) : null;
  }

  async listMerchants(): Promise<Merchant[]> {
    return [...this.merchants.values()].map(clone);
  }

  async savePurchase(purchase: PurchaseRequest): Promise<void> {
    this.purchases.set(purchase.id, clone(purchase));
  }

  async getPurchase(id: string): Promise<PurchaseRequest | null> {
    const purchase = this.purchases.get(id);
    return purchase ? clone(purchase) : null;
  }

  async findPurchaseByLink(provider: ProviderKind, linkId: string): Promise<PurchaseRequest | null> {
    for (const purchase of this.purchases.values()) {
      if (purchase.link.provider === provider && purchase.link.id === linkId) return clone(purchase);
    }
    return null;
  }

  async findPurchaseByIdempotencyKey(mandateId: string, key: string): Promise<PurchaseRequest | null> {
    for (const purchase of this.purchases.values()) {
      if (purchase.mandateId === mandateId && purchase.idempotencyKey === key) return clone(purchase);
    }
    return null;
  }

  async listPurchasesByMandate(mandateId: string): Promise<PurchaseRequest[]> {
    return this.sorted((p) => p.mandateId === mandateId);
  }

  async listPurchasesByUser(userId: string): Promise<PurchaseRequest[]> {
    return this.sorted((p) => p.userId === userId);
  }

  async listPurchasesByStatus(status: PurchaseStatus): Promise<PurchaseRequest[]> {
    return this.sorted((p) => p.status === status);
  }

  /** Newest first. */
  private sorted(predicate: (p: PurchaseRequest) => boolean): PurchaseRequest[] {
    return [...this.purchases.values()]
      .filter(predicate)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }
}
