import type {
  BudgetSnapshot,
  BudgetWindow,
  Currency,
  Mandate,
  Merchant,
  PolicyDecision,
  PolicyViolation,
  PurchaseRequest,
} from './types.js';
import { formatMoney, startOfBangkokDay, startOfBangkokMonth } from './util.js';

const SETTLED_STATUSES = new Set(['paid', 'refund_requested', 'partially_refunded', 'refunded']);

interface Usage {
  spent: number;
  reserved: number;
}

/**
 * Spend counted against a window starting at `since` (or all time).
 *
 * - Paid purchases count by payment time, net of refunds.
 * - Requests still awaiting approval with a live link count as *reserved*, so
 *   an agent cannot exceed a limit by opening many small requests at once.
 */
function usageSince(purchases: PurchaseRequest[], now: Date, since?: Date): Usage {
  let spent = 0;
  let reserved = 0;
  for (const p of purchases) {
    if (p.status === 'awaiting_approval') {
      const live = new Date(p.link.expiresAt).getTime() > now.getTime();
      if (live && (!since || new Date(p.createdAt) >= since)) reserved += p.amount;
    } else if (SETTLED_STATUSES.has(p.status) && p.payment) {
      if (!since || new Date(p.payment.paidAt) >= since) {
        spent += Math.max(0, p.payment.amount - p.refundedAmount);
      }
    }
  }
  return { spent, reserved };
}

function window(limit: number | undefined, usage: Usage): BudgetWindow | undefined {
  if (limit === undefined) return undefined;
  return {
    limit,
    spent: usage.spent,
    reserved: usage.reserved,
    remaining: Math.max(0, limit - usage.spent - usage.reserved),
  };
}

export function computeBudget(mandate: Mandate, purchases: PurchaseRequest[], now: Date): BudgetSnapshot {
  const pendingRequests = purchases.filter(
    (p) => p.status === 'awaiting_approval' && new Date(p.link.expiresAt).getTime() > now.getTime()
  ).length;
  return {
    currency: mandate.currency,
    perPurchase: mandate.limits.perPurchase,
    daily: window(mandate.limits.daily, usageSince(purchases, now, startOfBangkokDay(now))),
    monthly: window(mandate.limits.monthly, usageSince(purchases, now, startOfBangkokMonth(now))),
    lifetime: window(mandate.limits.lifetime, usageSince(purchases, now)),
    pendingRequests,
    maxPendingRequests: mandate.maxPendingRequests,
  };
}

export interface PolicyInput {
  mandate: Mandate;
  merchant: Merchant;
  amount: number;
  currency: Currency;
  /** Every purchase request filed under this mandate. */
  purchases: PurchaseRequest[];
  now: Date;
}

/** Pure function: decides whether a purchase request may be sent to the user. */
export function evaluatePurchase(input: PolicyInput): PolicyDecision {
  const { mandate, merchant, amount, currency, purchases, now } = input;
  const budget = computeBudget(mandate, purchases, now);
  const violations: PolicyViolation[] = [];
  const money = (value: number) => formatMoney(value, mandate.currency);

  if (mandate.status === 'revoked') {
    violations.push({ code: 'mandate_revoked', message: 'The user has revoked this mandate.' });
  }
  if (mandate.expiresAt && new Date(mandate.expiresAt).getTime() <= now.getTime()) {
    violations.push({ code: 'mandate_expired', message: `The mandate expired at ${mandate.expiresAt}.` });
  }
  if (currency !== mandate.currency) {
    violations.push({
      code: 'currency_mismatch',
      message: `The mandate is in ${mandate.currency}; this purchase is in ${currency}.`,
    });
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    violations.push({ code: 'amount_invalid', message: 'The amount must be a positive integer in the smallest currency unit.' });
  }

  if (!merchant.verified) {
    violations.push({
      code: 'merchant_not_verified',
      message: `${merchant.name} has not been verified by Omise, so agents cannot pay it.`,
    });
  }
  if (mandate.merchants.mode === 'allowlist' && !(mandate.merchants.merchantIds ?? []).includes(merchant.id)) {
    violations.push({
      code: 'merchant_not_allowed',
      message: `${merchant.name} is not on this mandate's merchant allowlist.`,
    });
  }
  if ((mandate.merchants.blockedCategories ?? []).includes(merchant.category)) {
    violations.push({
      code: 'merchant_category_blocked',
      message: `The user has blocked purchases in the "${merchant.category}" category.`,
    });
  }

  if (amount > mandate.limits.perPurchase) {
    violations.push({
      code: 'per_purchase_limit',
      message: `${money(amount)} exceeds the per-purchase limit of ${money(mandate.limits.perPurchase)}.`,
    });
  }
  const windows: Array<[PolicyViolation['code'], string, BudgetWindow | undefined]> = [
    ['daily_limit', 'daily', budget.daily],
    ['monthly_limit', 'monthly', budget.monthly],
    ['lifetime_limit', 'lifetime', budget.lifetime],
  ];
  for (const [code, label, w] of windows) {
    if (w && amount > w.remaining) {
      violations.push({
        code,
        message: `${money(amount)} exceeds the remaining ${label} budget of ${money(w.remaining)} (limit ${money(w.limit)}, spent ${money(w.spent)}, awaiting approval ${money(w.reserved)}).`,
      });
    }
  }

  if (budget.pendingRequests >= mandate.maxPendingRequests) {
    violations.push({
      code: 'too_many_pending',
      message: `${budget.pendingRequests} purchase request(s) are already waiting for the user's approval (maximum ${mandate.maxPendingRequests}). Wait for them to be paid, cancelled or expire.`,
    });
  }

  return { allowed: violations.length === 0, violations, budget };
}
