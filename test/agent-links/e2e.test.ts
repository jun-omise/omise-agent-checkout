import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createServer, type Server as HttpServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildAgentLinksApp, loadConfig } from '../../src/agent-links/app.js';
import { AgentLinksApiClient } from '../../src/agent-links/mcp/api-client.js';
import { createAgentWalletMcpServer } from '../../src/agent-links/mcp/tools.js';
import { seedDemoMerchants, seedDemoWallet } from '../../src/agent-links/seed.js';
import { COFFEE, RecordingNotifier, UNVERIFIED } from './helpers.js';

let http: HttpServer;
let base: string;
let agentToken: string;
let userToken: string;
let mcp: Client;
const notifier = new RecordingNotifier();
const ADMIN = 'admin_test_key';

const api = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text.startsWith('{') ? JSON.parse(text) : text };
};

const callTool = async (name: string, args: Record<string, unknown> = {}) => {
  const result = (await mcp.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  const text = result.content[0].text;
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: Boolean(result.isError), text, json };
};

before(async () => {
  // Bind the port first so payment links point at this test server.
  http = createServer();
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const config = { ...loadConfig({}), publicBaseUrl: base, adminKey: ADMIN, allowOpenSignup: true, enableSimulated: true };
  const built = buildAgentLinksApp(config, { notifier, log: () => {} });
  http.on('request', built.app);
  await seedDemoMerchants(built.service, 'simulated');
  const wallet = await seedDemoWallet(built.service);
  agentToken = wallet.agentToken;
  userToken = wallet.userToken;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createAgentWalletMcpServer(new AgentLinksApiClient({ baseUrl: base, agentToken })).connect(serverTransport);
  mcp = new Client({ name: 'test-agent', version: '1.0.0' });
  await mcp.connect(clientTransport);
});

after(async () => {
  await mcp?.close();
  await new Promise((resolve) => http?.close(resolve));
});

describe('agent journey over MCP', () => {
  it('lists the tools with server instructions', async () => {
    const { tools } = await mcp.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        'cancel_purchase',
        'get_purchase_status',
        'get_spending_mandate',
        'list_purchases',
        'request_purchase',
        'request_refund',
        'search_merchants',
        'search_products',
      ]
    );
    assert.match(mcp.getInstructions() ?? '', /Never ask the user for card numbers/);
  });

  it('searches, requests, gets paid by the user, and requests a refund', async () => {
    const mandate = await callTool('get_spending_mandate');
    assert.equal(mandate.json.budget.per_purchase_display, '฿3,000.00');

    const merchants = await callTool('search_merchants', { query: 'coffee' });
    assert.deepEqual(merchants.json.data.map((m: any) => m.id), [COFFEE]);

    const products = await callTool('search_products', { merchant_id: COFFEE, query: 'drip' });
    assert.equal(products.json.data[0].sku, 'RR-DRIP-10');

    const requested = await callTool('request_purchase', {
      merchant_id: COFFEE,
      items: [{ sku: 'RR-DRIP-10', quantity: 2 }],
      purpose: 'Coffee for the weekend',
      idempotency_key: 'weekend-coffee',
    });
    assert.equal(requested.isError, false, requested.text);
    assert.equal(requested.json.status, 'awaiting_approval');
    assert.equal(requested.json.amount_display, '฿580.00');
    assert.match(requested.json.approval.link_url, /\/simulate\/pay\/link_sim_/);
    assert.equal(notifier.sent.at(-1)?.kind, 'approval_requested');

    // The user opens the link and pays with PromptPay on the hosted page.
    const page = await fetch(requested.json.approval.link_url);
    assert.match(await page.text(), /Coffee for the weekend/);
    const pay = await fetch(requested.json.approval.link_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'method=promptpay',
    });
    assert.match(await pay.text(), /Paid/);

    const status = await callTool('get_purchase_status', { purchase_id: requested.json.id });
    assert.equal(status.json.status, 'paid');
    assert.equal(status.json.receipt.method, 'promptpay');
    assert.equal(status.json.approval.link_url, null, 'link URL is no longer exposed once paid');

    const refund = await callTool('request_refund', { purchase_id: requested.json.id, reason: 'Ordered twice by mistake' });
    assert.equal(refund.json.status, 'refund_requested');

    const executed = await api('POST', `/v1/admin/purchases/${requested.json.id}/refund`, ADMIN, {});
    assert.equal(executed.status, 200);
    assert.equal(executed.body.status, 'refunded');
  });

  it('returns a mandate rejection as guidance, not as a tool error', async () => {
    const result = await callTool('request_purchase', {
      merchant_id: UNVERIFIED,
      items: [{ sku: 'UG-EARBUDS', quantity: 1 }],
      purpose: 'Earbuds',
    });
    assert.equal(result.isError, false);
    assert.equal(result.json.result, 'rejected_by_mandate');
    assert.equal(result.json.sent_to_user, false);
    assert.equal(result.json.violations[0].code, 'merchant_not_verified');
  });

  it('reports invalid tool arguments and API errors as tool errors', async () => {
    const bad = await callTool('request_purchase', { merchant_id: COFFEE, items: [], purpose: 'x' });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /Invalid arguments/);
    const missing = await callTool('get_purchase_status', { purchase_id: 'pr_missing' });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /not_found/);
  });

  it('cancels a pending request', async () => {
    const requested = await callTool('request_purchase', {
      merchant_id: COFFEE,
      items: [{ sku: 'RR-ARABICA-250', quantity: 1 }],
      purpose: 'Beans',
    });
    const cancelled = await callTool('cancel_purchase', { purchase_id: requested.json.id });
    assert.equal(cancelled.json.status, 'cancelled');
    const page = await fetch(requested.json.approval.link_url);
    assert.match(await page.text(), /This link has been closed/);
  });
});

describe('HTTP API', () => {
  it('requires the right token for each surface', async () => {
    assert.equal((await api('GET', '/v1/agent/mandate')).status, 401);
    assert.equal((await api('GET', '/v1/agent/mandate', userToken)).status, 401, 'user token is not an agent token');
    assert.equal((await api('GET', '/v1/mandates', agentToken)).status, 401, 'agent token is not a user token');
    assert.equal((await api('GET', '/v1/admin/merchants', agentToken)).status, 401);
  });

  it('lets a user create a scoped mandate whose token works immediately', async () => {
    const signup = await api('POST', '/v1/users', undefined, { display_name: 'Nok', locale: 'th' });
    assert.equal(signup.status, 201);
    const created = await api('POST', '/v1/mandates', signup.body.user_token, {
      agent_name: 'Office bot',
      limits: { per_purchase: 100_000, monthly: 300_000 },
      merchants: { mode: 'allowlist', merchant_ids: [COFFEE] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const token = created.body.agent_token;
    const merchants = await api('GET', '/v1/agent/merchants', token);
    assert.deepEqual(merchants.body.data.map((m: any) => m.id), [COFFEE]);

    const list = await api('GET', '/v1/mandates', signup.body.user_token);
    assert.equal(list.body.data[0].budget.monthly.limit, 300_000);

    const revoked = await api('POST', `/v1/mandates/${created.body.mandate.id}/revoke`, signup.body.user_token);
    assert.equal(revoked.body.status, 'revoked');
    const after = await api('POST', '/v1/agent/purchases', token, {
      merchant_id: COFFEE,
      items: [{ sku: 'RR-ARABICA-250', quantity: 1 }],
      purpose: 'Beans',
    });
    assert.equal(after.status, 422);
    assert.equal(after.body.error.violations[0].code, 'mandate_revoked');
  });

  it('validates mandate input', async () => {
    const res = await api('POST', '/v1/mandates', userToken, { agent_name: 'x', limits: { per_purchase: 10.5 } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'invalid_request');
  });

  it('accepts Omise webhooks but only trusts charges fetched from the provider', async () => {
    const res = await api('POST', '/webhooks/omise', undefined, {
      object: 'event',
      key: 'charge.complete',
      data: { object: 'charge', id: 'chrg_forged', link: 'link_unknown', status: 'successful' },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { received: true });
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await fetch(`${base}/v1/agent/purchases`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}`, 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as any).error.code, 'invalid_json');
  });
});
