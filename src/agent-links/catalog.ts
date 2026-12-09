import type { EcommercePlatform } from '../services/ecommerce-platform.interface.js';
import type { Currency, Product } from './types.js';

/**
 * Prices always come from the merchant's catalog, never from the agent: the
 * agent names SKUs and quantities, the server computes the amount.
 */
export interface MerchantCatalog {
  search(query?: string, limit?: number): Promise<Product[]>;
  getBySku(sku: string): Promise<Product | null>;
}

export class InMemoryCatalog implements MerchantCatalog {
  private products: Map<string, Product>;

  constructor(products: Product[]) {
    this.products = new Map(products.map((p) => [p.sku, p]));
  }

  async search(query?: string, limit = 20): Promise<Product[]> {
    const q = query?.trim().toLowerCase();
    const all = [...this.products.values()];
    const hits = q
      ? all.filter((p) =>
          [p.sku, p.name, p.description ?? '', p.category ?? ''].some((field) => field.toLowerCase().includes(q))
        )
      : all;
    return hits.slice(0, limit);
  }

  async getBySku(sku: string): Promise<Product | null> {
    return this.products.get(sku) ?? null;
  }
}

/**
 * Exposes a store already connected through the existing e-commerce
 * integrations (Shopify, WooCommerce, Magento) as an agent-purchasable catalog.
 */
export class PlatformCatalog implements MerchantCatalog {
  constructor(
    private platform: EcommercePlatform,
    private currency: Currency = 'THB'
  ) {}

  async search(query?: string, limit = 20): Promise<Product[]> {
    const products = await this.platform.listProducts({ limit, search: query });
    return products.filter((p) => p.currency.toUpperCase() === this.currency).map((p) => this.toProduct(p));
  }

  async getBySku(sku: string): Promise<Product | null> {
    const product = await this.platform.searchProductBySku(sku);
    if (!product || product.currency.toUpperCase() !== this.currency) return null;
    return this.toProduct(product);
  }

  private toProduct(p: Awaited<ReturnType<EcommercePlatform['getProduct']>>): Product {
    return {
      sku: p.sku,
      name: p.name,
      description: p.description,
      price: p.price,
      currency: this.currency,
      category: p.category,
      inStock: p.stock > 0,
    };
  }
}
