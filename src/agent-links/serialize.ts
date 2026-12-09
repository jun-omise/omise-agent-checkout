import type { BudgetSnapshot, BudgetWindow, Mandate, Merchant, Product, PurchaseRequest } from './types.js';
import { formatMoney } from './util.js';

/** API representations use snake_case, like the Omise API. */

export function serializeMandate(m: Mandate) {
  return {
    object: 'mandate',
    id: m.id,
    user_id: m.userId,
    agent_name: m.agentName,
    description: m.description ?? null,
    currency: m.currency,
    limits: {
      per_purchase: m.limits.perPurchase,
      daily: m.limits.daily ?? null,
      monthly: m.limits.monthly ?? null,
      lifetime: m.limits.lifetime ?? null,
    },
    merchants: {
      mode: m.merchants.mode,
      merchant_ids: m.merchants.merchantIds ?? [],
      blocked_categories: m.merchants.blockedCategories ?? [],
    },
    approval: { mode: m.approval.mode },
    max_pending_requests: m.maxPendingRequests,
    link_ttl_seconds: m.linkTtlSeconds,
    share_link_with_agent: m.shareLinkWithAgent,
    status: m.status,
    expires_at: m.expiresAt ?? null,
    created_at: m.createdAt,
    revoked_at: m.revokedAt ?? null,
  };
}

function serializeWindow(w: BudgetWindow | undefined, currency: BudgetSnapshot['currency']) {
  if (!w) return null;
  return { ...w, remaining_display: formatMoney(w.remaining, currency) };
}

export function serializeBudget(b: BudgetSnapshot) {
  return {
    currency: b.currency,
    per_purchase: b.perPurchase,
    per_purchase_display: formatMoney(b.perPurchase, b.currency),
    daily: serializeWindow(b.daily, b.currency),
    monthly: serializeWindow(b.monthly, b.currency),
    lifetime: serializeWindow(b.lifetime, b.currency),
    pending_requests: b.pendingRequests,
    max_pending_requests: b.maxPendingRequests,
  };
}

export function serializeMerchant(m: Merchant, options: { admin?: boolean } = {}) {
  return {
    object: 'merchant',
    id: m.id,
    name: m.name,
    description: m.description ?? null,
    category: m.category,
    country: m.country,
    verified: m.verified,
    verified_at: m.verifiedAt ?? null,
    website: m.website ?? null,
    support_email: m.supportEmail ?? null,
    payment_methods: m.paymentMethods,
    agent_refund_window_days: m.agentRefundWindowDays,
    ...(options.admin
      ? { link_provider: m.linkProvider, links_plus_template_id: m.linksPlusTemplateId ?? null, created_at: m.createdAt }
      : {}),
  };
}

export function serializeProduct(p: Product) {
  return {
    sku: p.sku,
    name: p.name,
    description: p.description ?? null,
    price: p.price,
    price_display: formatMoney(p.price, p.currency),
    currency: p.currency,
    category: p.category ?? null,
    in_stock: p.inStock,
  };
}

function nextStep(p: PurchaseRequest, channel: string): string {
  switch (p.status) {
    case 'awaiting_approval':
      return `Waiting for the user to approve by paying the single-use Omise link sent via ${channel}. Never ask the user for card or bank details. Check again with get_purchase_status.`;
    case 'paid':
      return 'Paid. Share the receipt with the user. The merchant now fulfils the order.';
    case 'expired':
      return 'The link expired before the user paid; no money moved. Ask the user before requesting again.';
    case 'cancelled':
      return p.latePayments.length
        ? 'Cancelled. A payment arrived after cancellation and was refunded automatically.'
        : 'Cancelled; no money moved.';
    case 'refund_requested':
      return 'Refund request sent to the merchant for review. Check again later.';
    case 'partially_refunded':
      return 'Partially refunded.';
    case 'refunded':
      return 'Fully refunded.';
  }
}

export interface PurchaseView {
  /** Whether to include the payment link URL (agents only if the mandate allows). */
  includeLinkUrl: boolean;
  notificationChannel: string;
  includeEvents?: boolean;
}

export function serializePurchase(p: PurchaseRequest, view: PurchaseView) {
  const money = (amount: number) => formatMoney(amount, p.currency);
  return {
    object: 'purchase',
    id: p.id,
    status: p.status,
    mandate_id: p.mandateId,
    merchant: { id: p.merchantId, name: p.merchantName },
    agent_name: p.agentName,
    purpose: p.purpose,
    items: p.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      unit_price: i.unitPrice,
      quantity: i.quantity,
      amount: i.amount,
    })),
    amount: p.amount,
    amount_display: money(p.amount),
    currency: p.currency,
    approval: {
      method: 'payment_link',
      channel: view.notificationChannel,
      link_url: view.includeLinkUrl && p.status === 'awaiting_approval' ? p.link.url : null,
      expires_at: p.link.expiresAt,
    },
    receipt: p.payment
      ? {
          charge_id: p.payment.chargeId,
          paid_at: p.payment.paidAt,
          amount: p.payment.amount,
          amount_display: money(p.payment.amount),
          method: p.payment.method ?? null,
        }
      : null,
    refunded_amount: p.refundedAmount,
    refunds: p.refunds.map((r) => ({
      requested_at: r.requestedAt,
      requested_by: r.requestedBy,
      reason: r.reason,
      amount: r.amount,
      refund_id: r.refundId ?? null,
      refunded_at: r.refundedAt ?? null,
    })),
    late_payments: p.latePayments.map((l) => ({
      charge_id: l.chargeId,
      amount: l.amount,
      received_at: l.receivedAt,
      auto_refunded: Boolean(l.refundId),
    })),
    next_step: nextStep(p, view.notificationChannel),
    created_at: p.createdAt,
    updated_at: p.updatedAt,
    ...(view.includeEvents ? { events: p.events } : {}),
  };
}
