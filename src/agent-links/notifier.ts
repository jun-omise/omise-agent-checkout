import type { Locale, PurchaseRequest, WalletUser } from './types.js';
import { formatMoney } from './util.js';

export type NotificationKind =
  | 'approval_requested'
  | 'paid'
  | 'expired'
  | 'cancelled'
  | 'late_payment_refunded'
  | 'refunded';

export interface Notification {
  kind: NotificationKind;
  user: WalletUser;
  purchase: PurchaseRequest;
}

export interface RenderedNotification {
  title: string;
  body: string;
  /** One line for space-constrained channels (e.g. LINE button templates). */
  short: string;
  action?: { label: string; url: string };
}

export interface Notifier {
  /** Human-readable channel name returned to the agent, e.g. "line". */
  readonly channel: string;
  notify(notification: Notification): Promise<void>;
}

function minutesUntil(iso: string, now = new Date()): number {
  return Math.max(1, Math.round((new Date(iso).getTime() - now.getTime()) / 60_000));
}

function itemsSummary(p: PurchaseRequest): string {
  return p.items.map((i) => `${i.name} × ${i.quantity}`).join(', ');
}

/** Copy for each notification, in Thai, English and Japanese. */
export function renderNotification(n: Notification, now = new Date()): RenderedNotification {
  const p = n.purchase;
  const total = formatMoney(p.amount, p.currency);
  const locale: Locale = n.user.locale;
  const mins = minutesUntil(p.link.expiresAt, now);
  const items = itemsSummary(p);
  const short = `${total} · ${p.merchantName}`;
  const lastRefund = [...(p.refunds ?? [])].reverse().find((r) => r.refundId);
  const refunded = formatMoney(lastRefund?.amount ?? p.refundedAmount ?? 0, p.currency);

  const copy: Record<NotificationKind, Record<Locale, Omit<RenderedNotification, 'short'>>> = {
    approval_requested: {
      th: {
        title: `${p.agentName} ขออนุมัติการสั่งซื้อ`,
        body: `ร้านค้า: ${p.merchantName}\n${items}\nยอดรวม: ${total}\nลิงก์หมดอายุใน ${mins} นาที`,
        action: { label: 'ตรวจสอบและชำระเงิน', url: p.link.url },
      },
      en: {
        title: `${p.agentName} wants to make a purchase`,
        body: `Merchant: ${p.merchantName}\n${items}\nTotal: ${total}\nLink expires in ${mins} min`,
        action: { label: 'Review & pay', url: p.link.url },
      },
      ja: {
        title: `${p.agentName} から購入の承認依頼`,
        body: `加盟店: ${p.merchantName}\n${items}\n合計: ${total}\nリンクの有効期限: ${mins}分`,
        action: { label: '確認して支払う', url: p.link.url },
      },
    },
    paid: {
      th: { title: 'ชำระเงินสำเร็จ', body: `ชำระ ${total} ให้ ${p.merchantName} แล้ว (${p.id})` },
      en: { title: 'Payment complete', body: `Paid ${total} to ${p.merchantName} (${p.id})` },
      ja: { title: '支払い完了', body: `${p.merchantName} へ ${total} を支払いました（${p.id}）` },
    },
    expired: {
      th: { title: 'คำขอซื้อหมดอายุแล้ว', body: `คำขอซื้อจาก ${p.merchantName} (${total}) หมดอายุแล้ว ไม่มีการชำระเงิน` },
      en: { title: 'Purchase request expired', body: `The request to buy from ${p.merchantName} (${total}) expired. No payment was made.` },
      ja: { title: '購入リクエストの期限切れ', body: `${p.merchantName}（${total}）の購入リクエストは期限切れになりました。支払いは発生していません。` },
    },
    cancelled: {
      th: { title: 'คำขอซื้อถูกยกเลิก', body: `คำขอซื้อจาก ${p.merchantName} (${total}) ถูกยกเลิกแล้ว ไม่ต้องชำระเงิน` },
      en: { title: 'Purchase request cancelled', body: `The request to buy from ${p.merchantName} (${total}) was cancelled. No need to pay.` },
      ja: { title: '購入リクエストの取り消し', body: `${p.merchantName}（${total}）の購入リクエストは取り消されました。支払いは不要です。` },
    },
    late_payment_refunded: {
      th: { title: 'คืนเงินอัตโนมัติ', body: `เราได้รับการชำระเงินหลังจากคำขอซื้อ ${p.id} ถูกปิดแล้ว จึงคืนเงินให้อัตโนมัติ` },
      en: { title: 'Automatic refund', body: `A payment arrived after request ${p.id} had closed, so it was refunded automatically.` },
      ja: { title: '自動返金', body: `締め切り後のリクエスト ${p.id} に支払いがあったため、自動で返金しました。` },
    },
    refunded: {
      th: { title: 'คืนเงินแล้ว', body: `${p.merchantName} คืนเงิน ${refunded} ให้คุณแล้ว (${p.id})` },
      en: { title: 'Refund issued', body: `${p.merchantName} refunded ${refunded} to you (${p.id})` },
      ja: { title: '返金されました', body: `${p.merchantName} から ${refunded} が返金されました（${p.id}）` },
    },
  };
  return { ...(copy[n.kind][locale] ?? copy[n.kind].en), short };
}

/** Logs notifications. Default in development. */
export class ConsoleNotifier implements Notifier {
  readonly channel = 'console';

  constructor(private log: (line: string) => void = (line) => console.log(line)) {}

  async notify(n: Notification): Promise<void> {
    const r = renderNotification(n);
    const action = r.action ? `\n  → ${r.action.label}: ${r.action.url}` : '';
    this.log(`[notify:${n.kind}] to ${n.user.displayName}: ${r.title}\n  ${r.body.replace(/\n/g, '\n  ')}${action}`);
  }
}

const clip = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

/**
 * Pushes notifications through the LINE Messaging API. LINE is the default
 * messaging app in Thailand, and Payment Links+ already shares links via LINE.
 * Users without a lineUserId fall back to `fallback`.
 */
export class LineNotifier implements Notifier {
  readonly channel = 'line';

  constructor(
    private channelAccessToken: string,
    private fallback: Notifier = new ConsoleNotifier(),
    private fetchImpl: typeof fetch = fetch
  ) {}

  async notify(n: Notification): Promise<void> {
    if (!n.user.lineUserId) return this.fallback.notify(n);
    const r = renderNotification(n);
    const message = r.action
      ? {
          type: 'template',
          altText: clip(`${r.title}: ${r.body}`, 400),
          template: {
            type: 'buttons',
            title: clip(r.title, 40),
            text: clip(r.short, 60),
            actions: [{ type: 'uri', label: clip(r.action.label, 20), uri: r.action.url }],
          },
        }
      : { type: 'text', text: clip(`${r.title}\n${r.body}`, 5000) };

    const res = await this.fetchImpl('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.channelAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: n.user.lineUserId, messages: [message] }),
    });
    if (!res.ok) throw new Error(`LINE push failed with ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
