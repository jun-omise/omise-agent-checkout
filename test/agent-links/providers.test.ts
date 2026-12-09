import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LineNotifier, renderNotification } from '../../src/agent-links/notifier.js';
import { LinksPlusProvider } from '../../src/agent-links/providers/links-plus.js';
import { OmiseLinksProvider, type OmiseCoreClient } from '../../src/agent-links/providers/omise-links.js';
import type { Merchant, PurchaseRequest, WalletUser } from '../../src/agent-links/types.js';

const merchant: Merchant = {
  id: 'mch_1',
  name: 'Ratchada Roasters',
  category: 'food_and_beverage',
  country: 'TH',
  verified: true,
  paymentMethods: ['promptpay'],
  linkProvider: 'omise_links',
  linksPlusTemplateId: 'tmpl_1',
  agentRefundWindowDays: 14,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const linkInput = {
  purchaseId: 'pr_1',
  merchant,
  amount: 78_000,
  currency: 'THB' as const,
  title: 'Ratchada Roasters: beans ×2',
  description: 'Requested by Claude',
  expiresAt: new Date('2026-12-10T03:15:00.000Z'),
  returnUrl: 'https://agent-links.example/purchases/pr_1/complete',
  webhookUrl: 'https://agent-links.example/webhooks/links-plus/pr_1',
};

describe('OmiseLinksProvider (classic Links API)', () => {
  const calls: any[] = [];
  const core: OmiseCoreClient = {
    async createLink(params) {
      calls.push(['createLink', params]);
      return { object: 'link', id: 'link_test_1', payment_uri: 'https://link.omise.co/ABC', ...params };
    },
    async retrieveLink(id) {
      return {
        id,
        charges: {
          data: [
            { id: 'chrg_1', amount: 78_000, currency: 'thb', status: 'successful', paid_at: '2026-12-10T03:05:00Z', source: { type: 'promptpay' } },
            { id: 'chrg_2', amount: 78_000, currency: 'thb', status: 'failed', card: { brand: 'Visa' } },
          ],
        },
      };
    },
    async retrieveCharge(id) {
      return { id, amount: 78_000, currency: 'thb', status: 'successful', link: 'link_test_1', card: {} };
    },
    async createRefund(chargeId, amount) {
      return { id: 'rfnd_1', amount, charge: chargeId };
    },
    async destroyLink() {
      return false;
    },
  };
  const provider = new OmiseLinksProvider(() => core);

  it('creates a single-use link in lowercase currency', async () => {
    const link = await provider.createLink(linkInput);
    assert.deepEqual(calls[0][1], {
      amount: 78_000,
      currency: 'thb',
      title: 'Ratchada Roasters: beans ×2',
      description: 'Requested by Claude',
      multiple: false,
    });
    assert.deepEqual(link, {
      provider: 'omise_links',
      id: 'link_test_1',
      url: 'https://link.omise.co/ABC',
      providerEnforcesExpiry: false,
    });
  });

  it('maps charges listed under a link', async () => {
    const charges = await provider.listLinkCharges('link_test_1', merchant);
    assert.equal(charges[0].status, 'successful');
    assert.equal(charges[0].method, 'promptpay');
    assert.equal(charges[0].currency, 'THB');
    assert.equal(charges[0].linkId, 'link_test_1');
    assert.equal(charges[1].method, 'card');
  });

  it('reports a link that cannot be disabled', async () => {
    assert.equal(await provider.disableLink('link_test_1', merchant), false);
  });
});

describe('LinksPlusProvider (assumed contract)', () => {
  it('posts the template, amount, expiry and per-link webhook, and reads the URL', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ data: { id: 'lp_1', link_url: 'https://pay.example/lp_1', expiry: '2026-12-10T03:15:00Z' } }), {
        status: 201,
      });
    }) as typeof fetch;
    const provider = new LinksPlusProvider({
      baseUrl: 'https://linksplus-api.example',
      apiKey: 'lp_key',
      core: () => {
        throw new Error('not used');
      },
      fetchImpl,
    });
    const link = await provider.createLink({ ...linkInput, merchant: { ...merchant, linkProvider: 'links_plus' } });
    assert.equal(requests[0].url, 'https://linksplus-api.example/external/links');
    assert.equal((requests[0].init.headers as Record<string, string>).Authorization, 'Bearer lp_key');
    const body = JSON.parse(String(requests[0].init.body));
    assert.equal(body.template_id, 'tmpl_1');
    assert.equal(body.expiry, '2026-12-10T03:15:00.000Z');
    assert.equal(body.custom_webhook, linkInput.webhookUrl);
    assert.equal(body.metadata.purchase_id, 'pr_1');
    assert.deepEqual(link, { provider: 'links_plus', id: 'lp_1', url: 'https://pay.example/lp_1', providerEnforcesExpiry: true });
  });

  it('fails loudly on an unexpected response', async () => {
    const provider = new LinksPlusProvider({
      baseUrl: 'https://linksplus-api.example',
      apiKey: 'k',
      core: () => {
        throw new Error('not used');
      },
      fetchImpl: (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch,
    });
    await assert.rejects(provider.createLink(linkInput), /missing link id or URL/);
  });
});

describe('notifications', () => {
  const purchase = {
    id: 'pr_1',
    agentName: 'Claude',
    merchantName: 'Ratchada Roasters',
    items: [{ sku: 'RR', name: 'Arabica 250 g', unitPrice: 39_000, quantity: 2, amount: 78_000 }],
    amount: 78_000,
    currency: 'THB',
    link: { provider: 'simulated', id: 'l', url: 'https://pay.example/l', expiresAt: '2026-12-10T03:15:00.000Z' },
  } as unknown as PurchaseRequest;
  const user: WalletUser = { id: 'u', displayName: 'Nok', locale: 'th', lineUserId: 'U123', createdAt: '' };
  const now = new Date('2026-12-10T03:00:00.000Z');

  it('renders Thai, English and Japanese approval requests', () => {
    const th = renderNotification({ kind: 'approval_requested', user, purchase }, now);
    assert.match(th.title, /ขออนุมัติการสั่งซื้อ/);
    assert.match(th.body, /ยอดรวม: ฿780\.00/);
    assert.match(th.body, /15 นาที/);
    assert.equal(th.action?.url, 'https://pay.example/l');
    const en = renderNotification({ kind: 'approval_requested', user: { ...user, locale: 'en' }, purchase }, now);
    assert.match(en.body, /Total: ฿780\.00/);
    const ja = renderNotification({ kind: 'approval_requested', user: { ...user, locale: 'ja' }, purchase }, now);
    assert.match(ja.body, /合計: ฿780\.00/);
  });

  it('pushes a LINE button template within LINE field limits', async () => {
    let sent: any;
    const notifier = new LineNotifier('line_token', undefined, (async (_url: string, init: RequestInit) => {
      sent = { headers: init.headers, body: JSON.parse(String(init.body)) };
      return new Response('{}', { status: 200 });
    }) as typeof fetch);
    await notifier.notify({ kind: 'approval_requested', user, purchase });
    assert.equal(sent.headers.Authorization, 'Bearer line_token');
    assert.equal(sent.body.to, 'U123');
    const template = sent.body.messages[0].template;
    assert.equal(template.type, 'buttons');
    assert.ok([...template.title].length <= 40);
    assert.ok([...template.text].length <= 60);
    assert.ok([...template.actions[0].label].length <= 20);
    assert.equal(template.actions[0].uri, 'https://pay.example/l');
  });

  it('falls back when the user has no LINE ID', async () => {
    const fallback: any[] = [];
    const notifier = new LineNotifier('t', { channel: 'fallback', notify: async (n) => void fallback.push(n) }, (async () => {
      throw new Error('should not call LINE');
    }) as typeof fetch);
    await notifier.notify({ kind: 'paid', user: { ...user, lineUserId: undefined }, purchase });
    assert.equal(fallback.length, 1);
  });
});
