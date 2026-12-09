/** HTTP client for the agent side of the Agent Links+ API. */

export class AgentLinksApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: any
  ) {
    super(body?.error?.message ?? `Agent Links+ API returned ${status}`);
    this.name = 'AgentLinksApiError';
  }
}

export interface AgentLinksApiClientOptions {
  baseUrl: string;
  agentToken: string;
  fetchImpl?: typeof fetch;
}

export class AgentLinksApiClient {
  private baseUrl: string;
  private fetchImpl: typeof fetch;

  constructor(private options: AgentLinksApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getMandate() {
    return this.request('GET', '/v1/agent/mandate');
  }

  searchMerchants(query?: string) {
    return this.request('GET', `/v1/agent/merchants${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  }

  searchProducts(merchantId: string, query?: string, limit?: number) {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (limit) params.set('limit', String(limit));
    const qs = params.toString();
    return this.request('GET', `/v1/agent/merchants/${encodeURIComponent(merchantId)}/products${qs ? `?${qs}` : ''}`);
  }

  requestPurchase(body: {
    merchant_id: string;
    items: Array<{ sku: string; quantity: number }>;
    purpose: string;
    idempotency_key?: string;
  }) {
    return this.request('POST', '/v1/agent/purchases', body);
  }

  getPurchase(id: string) {
    return this.request('GET', `/v1/agent/purchases/${encodeURIComponent(id)}`);
  }

  listPurchases() {
    return this.request('GET', '/v1/agent/purchases');
  }

  cancelPurchase(id: string) {
    return this.request('POST', `/v1/agent/purchases/${encodeURIComponent(id)}/cancel`);
  }

  requestRefund(id: string, body: { reason: string; amount?: number }) {
    return this.request('POST', `/v1/agent/purchases/${encodeURIComponent(id)}/refund_request`, body);
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.options.agentToken}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = { error: { message: text.slice(0, 300) } };
    }
    if (!res.ok) throw new AgentLinksApiError(res.status, parsed);
    return parsed;
  }
}
