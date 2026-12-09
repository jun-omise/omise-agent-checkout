import { InMemoryCatalog } from './catalog.js';
import type { AgentLinksService } from './service.js';
import type { Mandate, Merchant, ProviderKind, WalletUser } from './types.js';

/** Fictional Thai merchants for demos. Prices in satang. */
export const DEMO_MERCHANTS = [
  {
    id: 'mch_demo_ratchada_roasters',
    name: 'Ratchada Roasters (demo)',
    description: 'Specialty coffee roasted in Bangkok',
    category: 'food_and_beverage',
    verified: true,
    paymentMethods: ['promptpay', 'truemoney', 'mobile_banking', 'card'] as const,
    products: [
      { sku: 'RR-ARABICA-250', name: 'Chiang Rai Arabica beans 250 g', price: 39000, category: 'coffee' },
      { sku: 'RR-DRIP-10', name: 'Drip bag coffee × 10', price: 29000, category: 'coffee' },
      { sku: 'RR-COLDBREW-6', name: 'Cold brew bottles × 6', price: 54000, category: 'coffee' },
    ],
  },
  {
    id: 'mch_demo_sukhumvit_stationery',
    name: 'Sukhumvit Stationery (demo)',
    description: 'Office supplies with same-day delivery in Bangkok',
    category: 'office_supplies',
    verified: true,
    paymentMethods: ['promptpay', 'mobile_banking', 'card', 'installment'] as const,
    products: [
      { sku: 'SS-A4-500', name: 'A4 copy paper, 500 sheets', price: 14500, category: 'paper' },
      { sku: 'SS-INK-BK', name: 'Black ink cartridge', price: 89000, category: 'printing' },
      { sku: 'SS-USBC-HUB', name: 'USB-C hub, 7-in-1', price: 129000, category: 'accessories' },
    ],
  },
  {
    id: 'mch_demo_andaman_day_trips',
    name: 'Andaman Day Trips (demo)',
    description: 'Island day trips from Phuket and Krabi',
    category: 'travel',
    verified: true,
    paymentMethods: ['promptpay', 'truemoney', 'card'] as const,
    products: [
      { sku: 'AD-ISLAND-ADULT', name: 'Island day trip, adult ticket', price: 240000, category: 'tour' },
      { sku: 'AD-SNORKEL', name: 'Snorkel gear rental', price: 35000, category: 'rental' },
    ],
  },
  {
    id: 'mch_demo_unverified_gadgets',
    name: 'Unverified Gadget Hub (demo)',
    description: 'Has not passed Omise merchant review',
    category: 'electronics',
    verified: false,
    paymentMethods: ['card'] as const,
    products: [{ sku: 'UG-EARBUDS', name: 'Wireless earbuds', price: 99000, category: 'audio' }],
  },
];

export async function seedDemoMerchants(service: AgentLinksService, linkProvider: ProviderKind): Promise<Merchant[]> {
  const merchants: Merchant[] = [];
  for (const m of DEMO_MERCHANTS) {
    merchants.push(
      await service.registerMerchant(
        {
          id: m.id,
          name: m.name,
          description: m.description,
          category: m.category,
          verified: m.verified,
          paymentMethods: [...m.paymentMethods],
          linkProvider,
          agentRefundWindowDays: 14,
        },
        new InMemoryCatalog(m.products.map((p) => ({ ...p, currency: 'THB', inStock: true })))
      )
    );
  }
  return merchants;
}

export async function seedDemoWallet(
  service: AgentLinksService,
  options: { agentToken?: string; lineUserId?: string } = {}
): Promise<{ user: WalletUser; userToken: string; mandate: Mandate; agentToken: string }> {
  const { user, userToken } = await service.createUser({
    displayName: 'Demo User',
    locale: 'th',
    lineUserId: options.lineUserId,
  });
  const { mandate, agentToken } = await service.createMandate(
    user.id,
    {
      agentName: 'Claude',
      description: 'Everyday purchases from verified Thai merchants',
      limits: { perPurchase: 300_000, daily: 500_000, monthly: 2_000_000 },
      merchants: { mode: 'any_verified', blockedCategories: ['gambling'] },
      maxPendingRequests: 3,
      linkTtlSeconds: 15 * 60,
      shareLinkWithAgent: true,
    },
    { agentToken: options.agentToken }
  );
  return { user, userToken, mandate, agentToken };
}
