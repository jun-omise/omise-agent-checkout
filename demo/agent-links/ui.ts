import { formatMoney } from '../../src/agent-links/util.js';
import type { BudgetSnapshot, BudgetWindow, PurchaseRequest } from '../../src/agent-links/types.js';
import { DemoEngine, type EngineEvent, type PolicyPreview, type ToolOutcome } from './engine.js';
import { SCENARIOS, type Director, type Method, type Station } from './scenarios.js';

type UiLang = 'ja' | 'en';
type PhoneLang = 'th' | 'en' | 'ja';

// ───────────────────────────── helpers ─────────────────────────────

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const money = (satang: number) => formatMoney(satang, 'THB');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const motion = (ms: number) => (reducedMotion() ? 0 : ms);
const behavior = (): ScrollBehavior => (reducedMotion() ? 'auto' : 'smooth');
const bkkTime = (d: Date, seconds = false) =>
  d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  });
const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const ICON = {
  check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cross: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  lock: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  key: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 8h6.5M12 8v2.5M14.5 8v2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  tool: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h3l1.5-4 2 8 1.5-4h3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  clock: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  shield: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l5 2v4c0 3.2-2.2 5.3-5 6.4-2.8-1.1-5-3.2-5-6.4v-4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M5.8 8.2l1.5 1.5 3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  qr: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 18v3" stroke="currentColor" stroke-width="1.8" fill="none"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 12.5h5" stroke="currentColor" stroke-width="1.8"/><path d="M5 6l10-3 1.5 3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  bank: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l9-5 9 5M4.5 10v8M9.5 10v8M14.5 10v8M19.5 10v8M3 20h18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  card: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.5 10h19M6 15h4" stroke="currentColor" stroke-width="1.8"/></svg>',
  face: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M6 15V9a3 3 0 013-3h6M33 6h6a3 3 0 013 3v6M42 33v6a3 3 0 01-3 3h-6M15 42H9a3 3 0 01-3-3v-6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M17 18v4M31 18v4M24 19v8h-2M18 32c3.5 3 8.5 3 12 0" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
  sun: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M3 13l1.4-1.4M11.6 4.4L13 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  moon: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.8A5.8 5.8 0 016.2 2.5 5.8 5.8 0 1013.5 9.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="3" width="3" height="10" rx="1" fill="currentColor"/><rect x="9" y="3" width="3" height="10" rx="1" fill="currentColor"/></svg>',
  next: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3l6 5-6 5z" fill="currentColor"/><rect x="11" y="3" width="2" height="10" rx="1" fill="currentColor"/></svg>',
};

const LOGO =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

// ───────────────────────────── copy ─────────────────────────────

const UI = {
  ja: {
    tagline: 'AI エージェントに決済情報を渡さずに、買い物を任せる',
    concept: 'コンセプトデモ',
    phoneLang: 'スマホの言語',
    play: '再生',
    pause: '一時停止',
    next: '次へ',
    restart: '最初から',
    speed: '速度',
    theme: 'テーマ切り替え',
    agentTitle: 'Claude',
    agentSub: 'AI エージェント · MCP で接続',
    agentFoot: '会話は台本です。ツールの結果は本物のエンジンが返しています。',
    holds: 'Claude の手元にあるもの',
    holdsYes: 'この委任専用の agent_token',
    holdsNo: 'カード番号・銀行ログイン・OTP',
    engineTitle: 'Agent Links+ エンジン',
    engineSub: 'サーバーと同じコードが、このページの中で動いています',
    mandate: '委任',
    verifiedOnly: '審査済み加盟店のみ',
    perPurchase: '1回の上限',
    spent: '支払い済み',
    reserved: '承認待ち（確保済み）',
    thisRequest: '今回のリクエスト',
    policy: 'ポリシー判定',
    policyIdle: 'リクエストが届くと、ここで7項目を判定します',
    links: '決済リンク',
    linksIdle: 'まだリンクはありません',
    log: 'イベント',
    stations: ['リクエスト', '委任チェック', '単発リンク', '支払い＝承認', 'Omise で検証', 'レシート'],
    rows: {
      mandate: '委任が有効',
      verified: 'Omise 審査済みの加盟店',
      scope: '許可された加盟店・カテゴリ',
      per: '1回の上限',
      daily: '今日の残り',
      monthly: '今月の残り',
      pending: '承認待ちの件数',
    },
    status: {
      awaiting_approval: '承認待ち',
      paid: '支払い済み',
      expired: '期限切れ',
      cancelled: '取消',
      refund_requested: '返金リクエスト中',
      refunded: '返金済み',
      partially_refunded: '一部返金',
    } as Record<string, string>,
    singleUse: '1回限り',
    expiresIn: '残り',
    lateRefunded: '期限後の支払いを自動返金',
    merchantReview: '加盟店の返金レビュー',
    refundBtn: (a: string) => `${a} を返金する`,
    verdictOk: '7項目すべて OK · リンク作成へ',
    verdictNg: (rows: string) => `委任の範囲外（${rows}）。ユーザーには何も送りません`,
    agentGets: 'エージェントへの返答',
    done: '完了',
    doneBody: '別のシナリオを選ぶか、もう一度再生できます。',
    replay: 'もう一度',
    nextScenario: '次のシナリオ',
    autoNext: '数秒後に次のシナリオへ進みます。',
    log_tool: (n: string) => `Claude → ${n}`,
    log_allowed: '委任の範囲内（7項目すべて OK）',
    log_rejected: (codes: string) => `委任の範囲外：${codes}。ユーザーには何も送らない`,
    log_link: (id: string, mins: number) => `1回限りのリンク ${id} を作成（${mins}分で失効）`,
    log_notify: (title: string) => `LINE に送信：${title}`,
    log_webhook: (id: string) => `webhook 受信：${id}（本文は信用しない）`,
    log_forged: (id: string) => `webhook 受信：${id}（送信元不明）`,
    log_paid: 'Omise に照会 → このリンクでの支払いを確認 → 支払い済みに',
    log_ignored: 'Omise に照会 → 該当する課金なし → 無視',
    log_late: '締め切り後の支払い → 自動で返金',
    log_dup: '同じ課金の重複通知 → 1回だけ反映',
    log_time: (m: number) => `${m}分経過`,
    timeLater: (m: number) => `${m}分後`,
    log_expired: 'リンク失効 → 確保していた予算を解放',
    log_cancelled: 'リクエスト取消 → リンクを閉じる',
    log_refund_req: (a: string) => `返金リクエスト ${a} → 加盟店のレビュー待ち`,
    log_refunded: (a: string) => `加盟店が ${a} を返金`,
    tap: 'タップ',
    results: (n: number) => `${n}件`,
    rejectedBadge: '委任の範囲外',
  },
  en: {
    tagline: 'Let an AI agent shop for you without handing it your payment details',
    concept: 'Concept demo',
    phoneLang: 'Phone language',
    play: 'Play',
    pause: 'Pause',
    next: 'Next',
    restart: 'Restart',
    speed: 'Speed',
    theme: 'Toggle theme',
    agentTitle: 'Claude',
    agentSub: 'AI agent · connected over MCP',
    agentFoot: 'The dialogue is scripted. Tool results come from the real engine.',
    holds: 'What Claude holds',
    holdsYes: 'an agent_token for this mandate',
    holdsNo: 'card number, bank login, OTP',
    engineTitle: 'Agent Links+ engine',
    engineSub: 'The same code as the server, running in this page',
    mandate: 'Mandate',
    verifiedOnly: 'Verified merchants only',
    perPurchase: 'Per purchase',
    spent: 'Paid',
    reserved: 'Awaiting approval (reserved)',
    thisRequest: 'This request',
    policy: 'Policy check',
    policyIdle: 'Each request is checked against seven rules here',
    links: 'Payment links',
    linksIdle: 'No links yet',
    log: 'Events',
    stations: ['Request', 'Mandate check', 'Single-use link', 'Pay = approve', 'Verified by Omise', 'Receipt'],
    rows: {
      mandate: 'Mandate is active',
      verified: 'Omise-verified merchant',
      scope: 'Allowed merchant and category',
      per: 'Per-purchase limit',
      daily: 'Left today',
      monthly: 'Left this month',
      pending: 'Requests awaiting approval',
    },
    status: {
      awaiting_approval: 'Awaiting approval',
      paid: 'Paid',
      expired: 'Expired',
      cancelled: 'Cancelled',
      refund_requested: 'Refund requested',
      refunded: 'Refunded',
      partially_refunded: 'Partly refunded',
    } as Record<string, string>,
    singleUse: 'single use',
    expiresIn: 'expires in',
    lateRefunded: 'late payment refunded automatically',
    merchantReview: 'Merchant refund review',
    refundBtn: (a: string) => `Refund ${a}`,
    verdictOk: 'All 7 checks pass · creating the link',
    verdictNg: (rows: string) => `Outside the mandate (${rows}). Nothing is sent to the user`,
    agentGets: 'What the agent gets back',
    done: 'Done',
    doneBody: 'Pick another scenario, or play this one again.',
    replay: 'Play again',
    nextScenario: 'Next scenario',
    autoNext: 'The next scenario starts in a few seconds.',
    log_tool: (n: string) => `Claude → ${n}`,
    log_allowed: 'Inside the mandate (all seven checks pass)',
    log_rejected: (codes: string) => `Outside the mandate: ${codes}. Nothing sent to the user`,
    log_link: (id: string, mins: number) => `Single-use link ${id} created (expires in ${mins} min)`,
    log_notify: (title: string) => `LINE push: ${title}`,
    log_webhook: (id: string) => `Webhook for ${id} received (body not trusted)`,
    log_forged: (id: string) => `Webhook for ${id} received (unknown sender)`,
    log_paid: 'Asked Omise → paid through this link → marked paid',
    log_ignored: 'Asked Omise → no such charge → ignored',
    log_late: 'Payment after close → refunded automatically',
    log_dup: 'Duplicate notice for the same charge → applied once',
    log_time: (m: number) => `${m} minutes pass`,
    timeLater: (m: number) => `${m} minutes later`,
    log_expired: 'Link expired → reserved budget released',
    log_cancelled: 'Request cancelled → link closed',
    log_refund_req: (a: string) => `Refund request for ${a} → waiting for the merchant`,
    log_refunded: (a: string) => `Merchant refunded ${a}`,
    tap: 'Tap',
    results: (n: number) => `${n} result${n === 1 ? '' : 's'}`,
    rejectedBadge: 'Outside mandate',
  },
};

const PHONE = {
  th: {
    today: 'วันนี้',
    empty: 'ยังไม่มีข้อความ',
    oaSub: 'บัญชีทางการ',
    secure: 'ชำระเงินอย่างปลอดภัย',
    requestedBy: (a: string) => `${a} ขอซื้อ`,
    total: 'ยอดรวม',
    expiresIn: (t: string) => `หมดอายุใน ${t}`,
    choose: 'เลือกวิธีชำระเงิน',
    methods: { promptpay: 'PromptPay QR', truemoney: 'TrueMoney Wallet', mobile_banking: 'โมบายแบงก์กิ้ง', card: 'บัตรเครดิต / เดบิต' },
    note: 'การชำระเงินนี้คือการอนุมัติคำสั่งซื้อ เอเจนต์ไม่เห็นข้อมูลการชำระเงินของคุณ',
    closed: 'ลิงก์นี้ถูกปิดแล้ว',
    paidAlready: 'ชำระเงินแล้ว',
    expiredWarn: 'คำขอนี้หมดอายุแล้ว หากชำระตอนนี้ ระบบจะคืนเงินให้อัตโนมัติ',
    scan: 'สแกนด้วยแอปธนาคาร',
    openBank: 'เปิดแอปธนาคาร',
    bankTitle: 'ยืนยันการโอนเงิน',
    to: 'ไปยัง',
    via: 'ผ่าน',
    faceId: 'ยืนยันด้วย Face ID',
    balance: 'ยอดเงินคงเหลือ',
    pin: 'ใส่รหัส PIN',
    confirm: 'ยืนยันการชำระเงิน',
    cardNumber: 'หมายเลขบัตร',
    payBtn: (a: string) => `ชำระ ${a}`,
    otpTitle: 'ยืนยันตัวตน (3-D Secure)',
    otpSent: 'ส่งรหัส OTP ไปที่ +66 8x-xxx-5555 แล้ว',
    verify: 'ยืนยัน',
    processing: 'กำลังดำเนินการ…',
    done: 'ชำระเงินสำเร็จ',
    back: 'กำลังกลับไปที่ LINE…',
    demoBank: 'ธนาคาร (จำลอง)',
    testCard: 'บัตรทดสอบ',
  },
  en: {
    today: 'Today',
    empty: 'No messages yet',
    oaSub: 'Official account',
    secure: 'Secure checkout',
    requestedBy: (a: string) => `Requested by ${a}`,
    total: 'Total',
    expiresIn: (t: string) => `Expires in ${t}`,
    choose: 'Choose how to pay',
    methods: { promptpay: 'PromptPay QR', truemoney: 'TrueMoney Wallet', mobile_banking: 'Mobile banking', card: 'Credit / debit card' },
    note: 'Paying here approves this purchase. The agent never sees your payment details.',
    closed: 'This link has been closed',
    paidAlready: 'Already paid',
    expiredWarn: 'This request has expired. If you pay now, it will be refunded automatically.',
    scan: 'Scan with your banking app',
    openBank: 'Open banking app',
    bankTitle: 'Confirm transfer',
    to: 'To',
    via: 'Via',
    faceId: 'Confirm with Face ID',
    balance: 'Balance',
    pin: 'Enter PIN',
    confirm: 'Confirm payment',
    cardNumber: 'Card number',
    payBtn: (a: string) => `Pay ${a}`,
    otpTitle: 'Verify it’s you (3-D Secure)',
    otpSent: 'Code sent to +66 8x-xxx-5555',
    verify: 'Verify',
    processing: 'Processing…',
    done: 'Payment complete',
    back: 'Returning to LINE…',
    demoBank: 'Bank (simulated)',
    testCard: 'Test card',
  },
  ja: {
    today: '今日',
    empty: 'メッセージはまだありません',
    oaSub: '公式アカウント',
    secure: '安全なお支払い',
    requestedBy: (a: string) => `${a} からのリクエスト`,
    total: '合計',
    expiresIn: (t: string) => `残り ${t}`,
    choose: '支払い方法を選択',
    methods: { promptpay: 'PromptPay QR', truemoney: 'TrueMoney Wallet', mobile_banking: 'モバイルバンキング', card: 'クレジット / デビットカード' },
    note: 'ここでの支払いが購入の承認になります。エージェントに支払い情報は渡りません。',
    closed: 'このリンクは閉じられています',
    paidAlready: '支払い済み',
    expiredWarn: 'このリクエストは期限切れです。今支払うと自動で返金されます。',
    scan: '銀行アプリで読み取ってください',
    openBank: '銀行アプリを開く',
    bankTitle: '送金の確認',
    to: '送金先',
    via: '方法',
    faceId: 'Face ID で確認',
    balance: '残高',
    pin: 'PIN を入力',
    confirm: '支払いを確定',
    cardNumber: 'カード番号',
    payBtn: (a: string) => `${a} を支払う`,
    otpTitle: '本人確認（3-D セキュア）',
    otpSent: '+66 8x-xxx-5555 に確認コードを送信しました',
    verify: '確認',
    processing: '処理中…',
    done: '支払い完了',
    back: 'LINE に戻ります…',
    demoBank: '銀行（デモ）',
    testCard: 'テストカード',
  },
};

// ───────────────────────────── run control ─────────────────────────────

class Aborted extends Error {}

const settings = {
  ui: 'en' as UiLang,
  phone: 'en' as PhoneLang,
  scenario: 0,
  playing: true,
  speed: 1,
  theme: 'light' as 'light' | 'dark',
};
const u = () => UI[settings.ui];
const p = () => PHONE[settings.phone];

/** One playthrough of a scenario. Restarting aborts it and every wait it owns. */
class Run {
  aborted = false;
  private cancels = new Set<() => void>();
  private arms = new Set<() => void>();
  private advance: (() => void) | null = null;

  abort() {
    this.aborted = true;
    for (const cancel of [...this.cancels]) cancel();
  }

  check() {
    if (this.aborted) throw new Aborted();
  }

  sleep(ms: number): Promise<void> {
    this.check();
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        this.cancels.delete(cancel);
        reject(new Aborted());
      };
      const timer = setTimeout(() => {
        this.cancels.delete(cancel);
        resolve();
      }, ms / settings.speed);
      this.cancels.add(cancel);
    });
  }

  /** Waits for Next, for `hook` to call done, or (while playing) for the timer. */
  gate(ms: number, hook?: (done: () => void) => () => void): Promise<void> {
    this.check();
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unhook: (() => void) | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        unhook?.();
        this.cancels.delete(cancel);
        this.arms.delete(arm);
        if (this.advance === done) this.advance = null;
      };
      const done = () => {
        cleanup();
        resolve();
      };
      const cancel = () => {
        cleanup();
        reject(new Aborted());
      };
      const arm = () => {
        clearTimeout(timer);
        timer = settings.playing ? setTimeout(done, ms / settings.speed) : undefined;
      };
      this.cancels.add(cancel);
      this.arms.add(arm);
      this.advance = done;
      unhook = hook?.(done);
      arm();
    });
  }

  next() {
    this.advance?.();
  }

  rearm() {
    for (const arm of [...this.arms]) arm();
  }
}

let run = new Run();
let engine: DemoEngine | null = null;
let unsubscribe: (() => void) | null = null;
let stepIndex = 0;
let preview: PolicyPreview | null = null;
let budgetCache: BudgetSnapshot | null = null;
let purchasesCache: PurchaseRequest[] = [];
let refundReview: { purchaseId: string; amount: number; reason: string } | null = null;

const eng = () => {
  if (!engine) throw new Aborted();
  return engine;
};

/**
 * Scrolls `el` into view when it is off screen. On narrow layouts the page follows the story;
 * on wide ones only `wide` targets move (an engine card hidden below the fold of its pane).
 */
function follow(el: Element | null | undefined, wide = false) {
  if (!el) return;
  if (!wide && !window.matchMedia('(max-width: 1180px)').matches) return;
  const r = el.getBoundingClientRect();
  if (!r.height) return;
  const sticky = window.matchMedia('(max-width: 1180px)').matches ? $('narration').getBoundingClientRect().bottom : 0;
  let top = Math.max(0, sticky);
  let bottom = window.innerHeight;
  for (let a = el.parentElement; a; a = a.parentElement) {
    const style = getComputedStyle(a);
    if (/(auto|scroll)/.test(style.overflowY) && a.scrollHeight > a.clientHeight) {
      const ar = a.getBoundingClientRect();
      top = Math.max(top, ar.top);
      bottom = Math.min(bottom, ar.bottom);
    }
  }
  if (r.top >= top - 1 && r.bottom <= bottom + 1) return;
  el.scrollIntoView({ block: 'nearest', behavior: behavior() });
}

// ───────────────────────────── route rail ─────────────────────────────

const STATIONS: Station[] = ['agent', 'policy', 'link', 'user', 'verify', 'receipt'];
const stationState: Record<Station, '' | 'done' | 'active' | 'fail'> = {
  agent: '',
  policy: '',
  link: '',
  user: '',
  verify: '',
  receipt: '',
};
let activeStation: Station = 'agent';

function buildRail() {
  $('rail').innerHTML = `
    <div class="rail-track"><div class="rail-fill"></div><div class="rail-token"></div></div>
    <ol class="stations">${STATIONS.map(
      (s, i) => `<li class="station" data-s="${s}"><span class="dot">${i + 1}</span><span class="label">${esc(u().stations[i])}</span></li>`
    ).join('')}</ol>
    <p class="rail-caption"></p>`;
  renderRail();
}

function setStation(station: Station, failed = false) {
  const idx = STATIONS.indexOf(station);
  STATIONS.forEach((s, i) => {
    if (i < idx) stationState[s] = 'done';
    if (i > idx) stationState[s] = '';
  });
  stationState[station] = failed ? 'fail' : 'active';
  activeStation = station;
  renderRail();
}

function renderRail() {
  const rail = $('rail');
  const idx = STATIONS.indexOf(activeStation);
  const pct = `${(idx / (STATIONS.length - 1)) * 100}%`;
  const failed = stationState[activeStation] === 'fail';
  (rail.querySelector('.rail-fill') as HTMLElement).style.width = pct;
  const token = rail.querySelector('.rail-token') as HTMLElement;
  token.style.left = pct;
  token.classList.toggle('fail', failed);
  STATIONS.forEach((s, i) => {
    const li = rail.querySelector(`[data-s="${s}"]`)!;
    li.className = `station ${stationState[s]}`;
    li.querySelector('.dot')!.innerHTML = stationState[s] === 'fail' ? ICON.cross : stationState[s] === 'done' ? ICON.check : String(i + 1);
  });
  rail.querySelector('.rail-caption')!.textContent = `${idx + 1} · ${u().stations[idx]}`;
}

// ───────────────────────────── narration ─────────────────────────────

function renderNarration(title: string, body: string) {
  const sc = SCENARIOS[settings.scenario];
  $('step-count').textContent = `${String(stepIndex).padStart(2, '0')} / ${String(sc.steps).padStart(2, '0')}`;
  $('step-title').textContent = title;
  $('step-body').textContent = body;
  $('dots').innerHTML = Array.from({ length: sc.steps }, (_, i) => `<span class="${i < stepIndex ? 'on' : ''}"></span>`).join('');
  $('narration').classList.remove('finished');
}

// ───────────────────────────── agent chat ─────────────────────────────

function chatToBottom() {
  const chat = $('chat');
  chat.scrollTo({ top: chat.scrollHeight, behavior: behavior() });
}

function appendChat(el: HTMLElement) {
  $('chat').appendChild(el);
  chatToBottom();
  follow($('agent-foot'));
}

function addBubble(role: 'user' | 'agent', text: string) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;
  appendChat(el);
}

function toolSummary(name: string, args: Record<string, any>): string {
  if (name === 'request_purchase') return (args.items ?? []).map((i: any) => `${i.sku} ×${i.quantity}`).join(', ');
  if (name === 'request_refund') return `${money(Number(args.amount ?? 0))}`;
  if (args.query) return `“${args.query}”`;
  if (args.purchase_id) return args.purchase_id;
  if (args.merchant_id) return args.merchant_id;
  return '';
}

function toolBadge(outcome: ToolOutcome): { text: string; tone: string } {
  if (outcome.isError) return { text: outcome.result.code ?? 'error', tone: 'bad' };
  const r = outcome.result;
  if (r?.result === 'rejected_by_mandate') return { text: u().rejectedBadge, tone: 'bad' };
  if (r?.status) return { text: u().status[r.status] ?? r.status, tone: r.status === 'paid' ? 'ok' : r.status === 'awaiting_approval' ? 'warn' : '' };
  if (Array.isArray(r?.data)) return { text: u().results(r.data.length), tone: '' };
  return { text: 'ok', tone: 'ok' };
}

function addToolCall(name: string, args: Record<string, any>) {
  const el = document.createElement('details');
  el.className = 'tool pending';
  el.innerHTML = `<summary><span class="ti">${ICON.tool}</span><span class="tn">${esc(name)}</span><span class="ta">${esc(
    toolSummary(name, args)
  )}</span><span class="tb">···</span></summary>
    <div class="tj"><div class="tl">arguments</div><pre>${esc(JSON.stringify(args, null, 2))}</pre></div>`;
  appendChat(el);
  return el;
}

function finishToolCall(el: HTMLElement, outcome: ToolOutcome) {
  const badge = toolBadge(outcome);
  el.classList.remove('pending');
  const tb = el.querySelector('.tb')!;
  tb.textContent = badge.text;
  tb.className = `tb ${badge.tone}`;
  const res = document.createElement('div');
  res.className = 'tj';
  res.innerHTML = `<div class="tl">result${outcome.isError ? ' · isError' : ''}</div><pre>${esc(JSON.stringify(outcome.result, null, 2))}</pre>`;
  el.appendChild(res);
}

function setWaiting(text: string | null) {
  const el = $('agent-status');
  el.classList.toggle('on', Boolean(text));
  el.querySelector('span')!.textContent = text ?? '';
  chatToBottom();
}

// ───────────────────────────── engine panel ─────────────────────────────

function addLog(text: string, tone = '', mono = false): HTMLLIElement {
  const li = document.createElement('li');
  li.className = `${tone}${mono ? ' mono' : ''}`;
  li.innerHTML = `<time>${esc(bkkTime(eng().now(), true))}</time><span>${esc(text)}</span>`;
  const log = $('log');
  log.appendChild(li);
  log.scrollTop = log.scrollHeight;
  return li;
}

function meter(label: string, w: BudgetWindow | undefined, incoming: number) {
  if (!w) return '';
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / w.limit) * 100))}%`;
  const over = incoming > w.remaining;
  return `<div class="meter">
    <div class="mh"><span>${esc(label)}</span><span class="mv"><b>${esc(money(w.remaining))}</b> <em>/ ${esc(money(w.limit))}</em></span></div>
    <div class="bar"><i class="spent" style="width:${pct(w.spent)}"></i><i class="reserved" style="width:${pct(w.reserved)}"></i>${
      incoming ? `<i class="incoming${over ? ' over' : ''}" style="width:${pct(over ? Math.max(0, w.remaining) : incoming)}"></i>` : ''
    }</div>
    ${incoming && over ? `<div class="mo">${esc(u().thisRequest)} ${esc(money(incoming))} &gt; ${esc(money(w.remaining))}</div>` : ''}
  </div>`;
}

function renderMandate() {
  const b = budgetCache;
  if (!b) return;
  const incoming = preview?.amount ?? 0;
  const perOver = incoming > b.perPurchase;
  $('mandate').innerHTML = `
    <div class="ph"><h3>${esc(u().mandate)} <span class="muted">· Claude</span></h3><span class="chip">${ICON.shield}<span>${esc(u().verifiedOnly)}</span></span></div>
    <div class="meter">
      <div class="mh"><span>${esc(u().perPurchase)}</span><span class="mv"><b>${esc(money(b.perPurchase))}</b></span></div>
      <div class="bar">${
        incoming ? `<i class="incoming${perOver ? ' over' : ''}" style="width:${Math.min(100, (incoming / b.perPurchase) * 100)}%"></i>` : ''
      }</div>
      ${
        incoming
          ? `<div class="mo${perOver ? '' : ' quiet'}">${esc(u().thisRequest)} ${esc(money(incoming))}${perOver ? ` &gt; ${esc(money(b.perPurchase))}` : ''}</div>`
          : ''
      }
    </div>
    ${meter(u().rows.daily, b.daily, incoming)}
    ${meter(u().rows.monthly, b.monthly, incoming)}
    <div class="legend"><span><i class="spent"></i>${esc(u().spent)}</span><span><i class="reserved"></i>${esc(u().reserved)}</span><span><i class="incoming"></i>${esc(
      u().thisRequest
    )}</span></div>`;
}

type RowKey = keyof (typeof UI)['ja']['rows'];

function policyRows(pv: PolicyPreview) {
  const codes = new Set(pv.decision.violations.map((v) => v.code));
  const b = pv.decision.budget;
  const rows: Array<{ key: RowKey; fail: boolean; detail: string }> = [
    { key: 'mandate', fail: codes.has('mandate_revoked') || codes.has('mandate_expired'), detail: 'active' },
    { key: 'verified', fail: codes.has('merchant_not_verified'), detail: pv.merchant.name },
    { key: 'scope', fail: codes.has('merchant_not_allowed') || codes.has('merchant_category_blocked'), detail: pv.merchant.category },
    { key: 'per', fail: codes.has('per_purchase_limit'), detail: money(b.perPurchase) },
    { key: 'daily', fail: codes.has('daily_limit'), detail: b.daily ? money(b.daily.remaining) : '' },
    { key: 'monthly', fail: codes.has('monthly_limit'), detail: b.monthly ? money(b.monthly.remaining) : '' },
    { key: 'pending', fail: codes.has('too_many_pending'), detail: `${b.pendingRequests} < ${b.maxPendingRequests}` },
  ];
  // Amount rows read "≤ limit" when they pass and "> limit" when they fail; the amount is in the card header.
  for (const row of rows) {
    if (row.key === 'per' || row.key === 'daily' || row.key === 'monthly') row.detail = `${row.fail ? '>' : '≤'} ${row.detail}`;
    if (row.key === 'pending' && row.fail) row.detail = row.detail.replace('<', '≥');
  }
  return rows;
}

async function animatePolicy(r: Run, pv: PolicyPreview) {
  const rows = policyRows(pv);
  const el = $('policy');
  el.innerHTML = `<div class="ph"><h3>${esc(u().policy)}</h3><span class="amount mono">${esc(money(pv.amount))}</span></div>
    <ul class="checks">${rows
      .map(
        (row) =>
          `<li data-k="${row.key}"><span class="ci"></span><span class="cl">${esc(u().rows[row.key])}</span><span class="cd mono">${esc(row.detail)}</span></li>`
      )
      .join('')}</ul><div class="verdict"></div>`;
  follow(el, true);
  for (const row of rows) {
    await r.sleep(motion(140));
    const li = el.querySelector(`li[data-k="${row.key}"]`)!;
    li.classList.add(row.fail ? 'fail' : 'pass');
    li.querySelector('.ci')!.innerHTML = row.fail ? ICON.cross : ICON.check;
  }
  const verdict = el.querySelector('.verdict') as HTMLElement;
  verdict.className = `verdict ${pv.decision.allowed ? 'pass' : 'fail'}`;
  if (pv.decision.allowed) {
    verdict.textContent = u().verdictOk;
  } else {
    const failed = rows.filter((row) => row.fail).map((row) => u().rows[row.key]);
    verdict.innerHTML = `<p>${esc(u().verdictNg(failed.join(settings.ui === 'ja' ? '、' : ', ')))}</p>
      <div class="agent-gets"><span>${esc(u().agentGets)}</span><code>${esc(pv.decision.violations.map((v) => v.message).join(' '))}</code></div>`;
  }
}

function renderLinks() {
  const el = $('links');
  const nowMs = eng().now().getTime();
  const items = purchasesCache.slice(0, 4);
  el.innerHTML = `<div class="ph"><h3>${esc(u().links)}</h3></div>${
    items.length
      ? `<div class="link-list">${items
          .map((pu) => {
            const open = pu.status === 'awaiting_approval';
            const left = new Date(pu.link.expiresAt).getTime() - nowMs;
            return `<div class="link ${esc(pu.status)}" data-pid="${esc(pu.id)}">
              <div class="lr"><b>${esc(pu.merchantName)}</b><span class="la mono">${esc(money(pu.amount))}</span></div>
              <div class="lr sub"><span class="mono">${esc(pu.link.id)}</span><span class="st ${esc(pu.status)}">${esc(u().status[pu.status] ?? pu.status)}</span></div>
              <div class="lr sub"><span>${esc(u().singleUse)}${pu.payment?.method ? ` · ${esc(pu.payment.method)}` : ''}</span>${
                open
                  ? `<span class="exp mono" data-exp="${esc(pu.link.expiresAt)}">${ICON.clock}<span>${esc(u().expiresIn)} ${esc(mmss(left))}</span></span>`
                  : ''
              }</div>
              ${pu.latePayments.some((l) => l.refundId) ? `<div class="note">${esc(u().lateRefunded)}</div>` : ''}
            </div>`;
          })
          .join('')}</div>`
      : `<p class="idle">${esc(u().linksIdle)}</p>`
  }${
    refundReview
      ? `<div class="review"><div class="rv-h">${esc(u().merchantReview)}</div><p>“${esc(refundReview.reason)}”</p>
         <button id="merchant-refund" class="btn primary">${esc(u().refundBtn(money(refundReview.amount)))}</button></div>`
      : ''
  }`;
}

let refreshing: Promise<void> = Promise.resolve();
function refresh(): Promise<void> {
  refreshing = refreshing
    .then(async () => {
      const current = engine;
      if (!current) return;
      const [budget, purchases] = await Promise.all([current.budget(), current.purchases()]);
      if (current !== engine) return;
      budgetCache = budget;
      purchasesCache = purchases;
      renderMandate();
      renderLinks();
      renderLineCards();
    })
    .catch((error) => console.error(error));
  return refreshing;
}

// ───────────────────────────── phone ─────────────────────────────

interface LineMessage {
  title: string;
  body: string;
  action?: string;
  purchaseId: string;
  at: Date;
}
const lineMessages: LineMessage[] = [];
let lineRendered = 0;
let phoneNote: string | null = null;

function renderLine() {
  const el = $('line');
  const parts: string[] = [`<div class="day">${esc(p().today)}</div>`];
  if (!lineMessages.length && !phoneNote) parts.push(`<p class="empty">${esc(p().empty)}</p>`);
  lineMessages.forEach((m, i) => {
    parts.push(`<div class="lm${i >= lineRendered ? ' new' : ''}"><div class="av">${LOGO}</div><div class="lb${m.action ? ' card' : ''}">
      <div class="lt">${esc(m.title)}</div><div class="lx">${esc(m.body)}</div>
      ${m.action ? `<button class="lbtn" data-pid="${esc(m.purchaseId)}">${esc(m.action)}</button>` : ''}
      </div><time>${esc(bkkTime(m.at))}</time></div>`);
  });
  lineRendered = lineMessages.length;
  if (phoneNote) parts.push(`<div class="ghost">${esc(phoneNote)}</div>`);
  el.innerHTML = parts.join('');
  renderLineCards();
  el.scrollTop = el.scrollHeight;
}

function renderLineCards() {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#line .lbtn')) {
    const pu = purchasesCache.find((x) => x.id === btn.dataset.pid);
    const link = pu && engine?.link(pu.link.id);
    const usable = Boolean(link && !link.disabled && !link.charges.some((c) => c.status === 'successful'));
    btn.classList.toggle('closed', !usable);
  }
}

function tick() {
  if (!engine) return;
  const now = engine.now();
  $('ph-time').textContent = bkkTime(now);
  $('eng-clock').textContent = `BKK ${bkkTime(now, true)}`;
  for (const el of document.querySelectorAll<HTMLElement>('[data-exp]')) {
    const left = new Date(el.dataset.exp!).getTime() - now.getTime();
    const label = el.closest('#sheet') ? p().expiresIn(mmss(left)) : `${u().expiresIn} ${mmss(left)}`;
    const span = el.querySelector('span');
    if (span) span.textContent = label;
  }
}

function sheet(html: string | null) {
  const el = $('sheet');
  if (html === null) {
    el.classList.remove('open');
    return;
  }
  el.innerHTML = `<div class="grab"></div>${html}`;
  el.scrollTop = 0;
  el.classList.add('open');
}

function qrSvg(seedText: string): string {
  let seed = [...seedText].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483647, 7) || 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const n = 29;
  const cells: string[] = [];
  const finder = (x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="7" height="7"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`;
  const reserved = (x: number, y: number) =>
    (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9) || (x >= 11 && x <= 17 && y >= 11 && y <= 17);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!reserved(x, y) && rand() > 0.5) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
  return `<svg viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect x="-2" y="-2" width="${n + 4}" height="${
    n + 4
  }" fill="#fff"/>${cells.join('')}${finder(0, 0)}${finder(n - 7, 0)}${finder(
    0,
    n - 7
  )}<rect x="11.5" y="11.5" width="6" height="6" rx="1.5" fill="#1b3a6b"/><path d="M12.9 14.5h3.2M14.5 12.9v3.2" stroke="#fff" stroke-width="1"/></svg>`;
}

/** Waits for a tap on one of `targets` (or Next / autoplay, which taps `preferred`). */
async function tap<T extends HTMLElement>(r: Run, targets: T[], preferred: T, ms = 1700, wide = false): Promise<T> {
  let chosen = preferred;
  preferred.classList.add('hint');
  preferred.dataset.tap = u().tap;
  follow(preferred, wide);
  try {
    await r.gate(ms, (done) => {
      const offs = targets.map((t) => {
        const h = (e: Event) => {
          e.preventDefault();
          chosen = t;
          done();
        };
        t.addEventListener('click', h);
        return () => t.removeEventListener('click', h);
      });
      return () => offs.forEach((off) => off());
    });
  } finally {
    preferred.classList.remove('hint');
  }
  chosen.classList.add('pressed');
  await r.sleep(motion(220));
  return chosen;
}

function hostedPage(pu: PurchaseRequest): string {
  const t = p();
  const e = eng();
  const link = e.link(pu.link.id);
  const paid = link?.charges.some((c) => c.status === 'successful');
  const expired = new Date(pu.link.expiresAt).getTime() <= e.now().getTime();
  let actions: string;
  if (paid) actions = `<p class="hp-state ok">${ICON.check}<span>${esc(t.paidAlready)}</span></p>`;
  else if (link?.disabled) actions = `<p class="hp-state">${esc(t.closed)}</p>`;
  else
    actions = `${expired ? `<p class="hp-warn">${esc(t.expiredWarn)}</p>` : ''}
      <div class="hp-label">${esc(t.choose)}</div>
      <div class="methods">${(['promptpay', 'truemoney', 'mobile_banking', 'card'] as Method[])
        .map(
          (m) =>
            `<button class="method" data-m="${m}"><span class="mi">${
              m === 'promptpay' ? ICON.qr : m === 'truemoney' ? ICON.wallet : m === 'mobile_banking' ? ICON.bank : ICON.card
            }</span><span>${esc(t.methods[m])}</span></button>`
        )
        .join('')}</div>`;
  return `<div class="hp">
    <div class="hp-top">${ICON.lock}<span>${esc(t.secure)} · Omise</span><em>demo</em></div>
    <div class="hp-merchant">${esc(pu.merchantName)}</div>
    <div class="hp-purpose"><span>${esc(t.requestedBy(pu.agentName))}</span><b>${esc(pu.purpose)}</b></div>
    <table class="hp-items">${pu.items
      .map((i) => `<tr><td>${esc(i.name)} × ${i.quantity}</td><td class="mono">${esc(money(i.amount))}</td></tr>`)
      .join('')}<tr class="tot"><td>${esc(t.total)}</td><td class="mono">${esc(money(pu.amount))}</td></tr></table>
    ${expired || paid || link?.disabled ? '' : `<div class="hp-exp" data-exp="${esc(pu.link.expiresAt)}">${ICON.clock}<span></span></div>`}
    ${actions}
    <p class="hp-note">${ICON.shield}<span>${esc(t.note)}</span></p>
  </div>`;
}

async function phoneApprove(r: Run, purchaseId: string, preferred: Method): Promise<string> {
  const t = p();
  renderLine();
  const btn = document.querySelector<HTMLButtonElement>(`#line .lbtn[data-pid="${CSS.escape(purchaseId)}"]`);
  if (btn) await tap(r, [btn], btn, 1500);
  const pu = (await eng().purchases()).find((x) => x.id === purchaseId)!;
  r.check();
  sheet(hostedPage(pu));
  tick();
  follow($('phone'));
  await r.sleep(motion(400));
  const methods = [...document.querySelectorAll<HTMLButtonElement>('#sheet .method')];
  if (!methods.length) {
    await r.sleep(1600);
    sheet(null);
    return preferred;
  }
  const chosenBtn = await tap(r, methods, methods.find((m) => m.dataset.m === preferred) ?? methods[0], 1900);
  const method = chosenBtn.dataset.m as Method;
  const amount = money(pu.amount);
  const go = () => $<HTMLButtonElement>('ph-go');

  if (method === 'promptpay') {
    sheet(`<div class="hp"><div class="hp-top">${ICON.lock}<span>PromptPay · Omise</span><em>demo</em></div>
      <div class="pp-band">PromptPay</div>
      <div class="qr">${qrSvg(pu.link.id)}</div><div class="qr-amt mono">${esc(amount)}</div><p class="hp-label c">${esc(t.scan)}</p>
      ${
        new Date(pu.link.expiresAt).getTime() > eng().now().getTime()
          ? `<div class="hp-exp c" data-exp="${esc(pu.link.expiresAt)}">${ICON.clock}<span></span></div>`
          : ''
      }
      <button class="btn primary wide" id="ph-go">${esc(t.openBank)}</button></div>`);
    tick();
    await tap(r, [go()], go(), 1900);
  }
  if (method === 'promptpay' || method === 'mobile_banking') {
    sheet(`<div class="bankapp"><div class="ba-top">${ICON.bank}<span>${esc(t.demoBank)}</span></div>
      <div class="ba-title">${esc(t.bankTitle)}</div><div class="ba-amt mono">${esc(amount)}</div>
      <dl><dt>${esc(t.to)}</dt><dd>${esc(pu.merchantName)}</dd><dt>${esc(t.via)}</dt><dd>${
        method === 'promptpay' ? 'PromptPay' : 'Omise'
      }</dd><dt>Ref</dt><dd class="mono">${esc(pu.id)}</dd></dl>
      <button class="btn primary wide" id="ph-go">${ICON.face}<span>${esc(t.faceId)}</span></button></div>`);
    await tap(r, [go()], go(), 1900);
    $('sheet').querySelector('.bankapp')!.classList.add('scanning');
    await r.sleep(motion(800));
  } else if (method === 'truemoney') {
    sheet(`<div class="bankapp tm"><div class="ba-top">${ICON.wallet}<span>TrueMoney Wallet · demo</span></div>
      <div class="ba-title">${esc(t.confirm)}</div><div class="ba-amt mono">${esc(amount)}</div>
      <dl><dt>${esc(t.to)}</dt><dd>${esc(pu.merchantName)}</dd><dt>${esc(t.balance)}</dt><dd class="mono">฿4,120.00</dd></dl>
      <div class="pin-label">${esc(t.pin)}</div><div class="pin" id="pin">${'<i></i>'.repeat(6)}</div>
      <button class="btn primary wide" id="ph-go">${esc(t.confirm)}</button></div>`);
    for (const dot of $('pin').querySelectorAll('i')) {
      await r.sleep(motion(110));
      dot.classList.add('on');
    }
    await tap(r, [go()], go(), 1500);
  } else if (method === 'card') {
    sheet(`<div class="hp"><div class="hp-top">${ICON.lock}<span>${esc(t.secure)} · Omise</span><em>demo</em></div>
      <div class="hp-merchant">${esc(pu.merchantName)}</div><div class="qr-amt mono left">${esc(amount)}</div>
      <label class="field"><span>${esc(t.cardNumber)} <em>${esc(t.testCard)}</em></span><b class="mono">4242 4242 4242 4242</b></label>
      <div class="field-row"><label class="field"><span>MM / YY</span><b class="mono">12 / 29</b></label><label class="field"><span>CVC</span><b class="mono">•••</b></label></div>
      <button class="btn primary wide" id="ph-go">${esc(t.payBtn(amount))}</button></div>`);
    await tap(r, [go()], go(), 1800);
    sheet(`<div class="bankapp"><div class="ba-top">${ICON.shield}<span>3-D Secure · ${esc(t.demoBank)}</span></div>
      <div class="ba-title">${esc(t.otpTitle)}</div><p class="otp-sent">${esc(t.otpSent)}</p>
      <div class="otp" id="otp">${'<i></i>'.repeat(6)}</div><div class="ba-amt small">${esc(pu.merchantName)} · <span class="mono">${esc(amount)}</span></div>
      <button class="btn primary wide" id="ph-go">${esc(t.verify)}</button></div>`);
    const digits = '482915';
    const boxes = [...$('otp').querySelectorAll('i')];
    for (let i = 0; i < boxes.length; i++) {
      await r.sleep(motion(120));
      boxes[i].textContent = digits[i];
    }
    await tap(r, [go()], go(), 1400);
  }

  sheet(`<div class="result"><div class="spin"></div><p>${esc(t.processing)}</p></div>`);
  await r.sleep(motion(700) || 1);
  setStation('verify');
  await eng().pay(pu.link.id, method === 'mobile_banking' ? 'mobile_banking_scb' : method);
  r.check();
  await refresh();
  r.check();
  sheet(`<div class="result ok"><div class="big">${ICON.check}</div><p class="rt">${esc(t.done)}</p><p class="ra mono">${esc(amount)}</p><p class="rb">${esc(
    t.back
  )}</p></div>`);
  await r.sleep(1500);
  sheet(null);
  return method;
}

// ───────────────────────────── director ─────────────────────────────

function makeDirector(r: Run): Director {
  return {
    t: (ja, en) => (settings.ui === 'ja' ? ja : en),

    async step(title, body, station) {
      r.check();
      stepIndex++;
      preview = null;
      renderMandate();
      setStation(station);
      renderNarration(title, body);
      await r.gate(2400 + body.length * (settings.ui === 'ja' ? 30 : 16));
    },

    async user(text) {
      r.check();
      addBubble('user', text);
      await r.sleep(800);
    },

    async agent(text) {
      r.check();
      const typing = document.createElement('div');
      typing.className = 'msg agent typing';
      typing.innerHTML = '<i></i><i></i><i></i>';
      appendChat(typing);
      await r.sleep(700);
      typing.remove();
      addBubble('agent', text);
      await r.sleep(1000 + text.length * 12);
    },

    async tool(name, args = {}) {
      r.check();
      const e = eng();
      addLog(u().log_tool(name), 'call');
      const el = addToolCall(name, args);
      let pv: PolicyPreview | null = null;
      if (name === 'request_purchase') {
        pv = await e.preview(String(args.merchant_id), args.items as Array<{ sku: string; quantity: number }>);
        r.check();
        preview = pv;
        renderMandate();
        setStation('policy');
        await animatePolicy(r, pv);
      }
      await r.sleep(400);
      const outcome = await e.tool(name, args as Record<string, any>);
      r.check();
      finishToolCall(el, outcome);
      await refresh();
      r.check();
      if (name === 'request_purchase' && pv) {
        if (outcome.result?.result === 'rejected_by_mandate') {
          setStation('policy', true);
          addLog(u().log_rejected(outcome.result.violations.map((v: any) => v.code).join(', ')), 'bad');
        } else if (!outcome.isError) {
          const pu = purchasesCache.find((x) => x.id === outcome.result.id);
          if (pu) {
            const mins = Math.round((new Date(pu.link.expiresAt).getTime() - e.now().getTime()) / 60_000);
            addLog(u().log_allowed, 'ok');
            addLog(u().log_link(pu.link.id, mins));
          }
          setStation('link');
        }
      }
      if (name === 'cancel_purchase' && !outcome.isError) addLog(u().log_cancelled);
      if (name === 'request_refund' && !outcome.isError) {
        const res = outcome.result;
        const last = res.refunds[res.refunds.length - 1];
        refundReview = { purchaseId: res.id, amount: last.amount, reason: last.reason };
        renderLinks();
        addLog(u().log_refund_req(money(last.amount)));
        follow($('links'), true);
      }
      await r.sleep(800);
      preview = null;
      return outcome.result;
    },

    waiting: setWaiting,

    async approve(purchaseId, method) {
      r.check();
      setStation('user');
      const used = await phoneApprove(r, purchaseId, method);
      await r.sleep(500);
      return used;
    },

    async payQuietly(purchaseId, method) {
      r.check();
      const pu = (await eng().purchases()).find((x) => x.id === purchaseId)!;
      await eng().pay(pu.link.id, method);
      r.check();
      await refresh();
      await r.sleep(600);
    },

    phoneNote(text) {
      phoneNote = text;
      renderLine();
    },

    async timeJump(minutes) {
      r.check();
      const el = $('timejump');
      el.querySelector('b')!.textContent = `+${minutes}:00`;
      el.querySelector('span')!.textContent = u().timeLater(minutes);
      el.classList.add('on');
      addLog(u().log_time(minutes), 'muted');
      await r.sleep(1100);
      await eng().advance(minutes * 60_000);
      r.check();
      await refresh();
      tick();
      if (purchasesCache.some((x) => x.status === 'expired')) addLog(u().log_expired);
      await r.sleep(900);
      el.classList.remove('on');
      await r.sleep(400);
    },

    async forgeWebhook(purchaseId) {
      r.check();
      await eng().forgeWebhook(purchaseId);
      r.check();
      await refresh();
      setStation('verify', true);
      await r.sleep(1800);
    },

    async merchantRefund(purchaseId) {
      r.check();
      renderLinks();
      const btn = $<HTMLButtonElement>('merchant-refund');
      await tap(r, [btn], btn, 1900, true);
      const pu = await eng().merchantRefund(purchaseId);
      r.check();
      refundReview = null;
      addLog(u().log_refunded(money(pu.refundedAmount)), 'ok');
      await refresh();
      await r.sleep(800);
    },
  };
}

function onEngineEvent(e: EngineEvent) {
  if (e.type === 'notification') {
    lineMessages.push({
      title: e.message.title,
      body: e.message.body,
      action: e.message.action?.label,
      purchaseId: e.purchase.id,
      at: eng().now(),
    });
    phoneNote = null;
    renderLine();
    addLog(u().log_notify(e.message.title), 'line');
    follow(document.querySelector('#line .lm:last-of-type'));
  } else if (e.type === 'webhook') {
    follow(addLog(e.forged ? u().log_forged(e.chargeId) : u().log_webhook(e.chargeId), e.forged ? 'warn' : ''));
  } else if (e.type === 'verified') {
    const text = { paid: u().log_paid, ignored: u().log_ignored, late_refunded: u().log_late, duplicate: u().log_dup }[e.outcome];
    follow(addLog(text, e.outcome === 'paid' ? 'ok' : e.outcome === 'duplicate' ? '' : 'warn'));
  } else if (e.type === 'log') {
    addLog(e.text, 'muted', true);
  }
}

// ───────────────────────────── lifecycle ─────────────────────────────

function staticCopy() {
  document.documentElement.lang = settings.ui;
  $('tagline').textContent = u().tagline;
  $('concept').textContent = u().concept;
  $('phone-lang-label').textContent = u().phoneLang;
  $('restart').setAttribute('aria-label', u().restart);
  $('restart').title = u().restart;
  $('theme').setAttribute('aria-label', u().theme);
  $('theme').title = u().theme;
  $('speed-label').textContent = u().speed;
  $('agent-title').textContent = u().agentTitle;
  $('agent-sub').textContent = u().agentSub;
  $('agent-foot').textContent = u().agentFoot;
  $('engine-title').textContent = u().engineTitle;
  $('engine-sub').textContent = u().engineSub;
  $('holds').innerHTML = `<div class="h-yes">${ICON.key}<span><em>${esc(u().holds)}</em><b>${esc(u().holdsYes)}</b></span></div>
    <div class="h-no">${ICON.cross}<s>${esc(u().holdsNo)}</s></div>`;
  $('log-title').textContent = u().log;
  $('oa-sub').textContent = p().oaSub;
  $('next').innerHTML = `${ICON.next}<span>${esc(u().next)}</span>`;
  updatePlay();
  for (const [group, value] of [
    ['ui-lang', settings.ui],
    ['phone-lang', settings.phone],
    ['speed', String(settings.speed)],
  ] as const) {
    for (const b of $(group).querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.v === value));
  }
  $('tabs').innerHTML = SCENARIOS.map(
    (s, i) =>
      `<button role="tab" aria-selected="${i === settings.scenario}" data-i="${i}"><span class="n mono">${String(i + 1).padStart(2, '0')}</span>${esc(
        s.title[settings.ui]
      )}</button>`
  ).join('');
}

function updatePlay() {
  const b = $('play');
  b.innerHTML = settings.playing ? `${ICON.pause}<span>${esc(u().pause)}</span>` : `${ICON.play}<span>${esc(u().play)}</span>`;
  b.setAttribute('aria-pressed', String(settings.playing));
}

async function start(index: number) {
  run.abort();
  const r = (run = new Run());
  settings.scenario = index;
  stepIndex = 0;
  preview = null;
  refundReview = null;
  budgetCache = null;
  lineMessages.length = 0;
  lineRendered = 0;
  phoneNote = null;
  purchasesCache = [];
  STATIONS.forEach((s) => (stationState[s] = ''));
  activeStation = 'agent';
  unsubscribe?.();
  unsubscribe = null;
  $('chat').innerHTML = '';
  $('log').innerHTML = '';
  setWaiting(null);
  sheet(null);
  $('timejump').classList.remove('on');
  staticCopy();
  buildRail();
  const tab = $('tabs').querySelector<HTMLElement>('[aria-selected="true"]');
  if (tab) $('tabs').scrollTo({ left: tab.offsetLeft - 16, behavior: behavior() });

  const sc = SCENARIOS[index];
  const fresh = await DemoEngine.create({ locale: settings.phone, linksCanBeClosed: sc.linksCanBeClosed });
  if (r !== run) return;
  engine = fresh;
  unsubscribe = engine.on(onEngineEvent);
  renderLine();
  $('policy').innerHTML = `<div class="ph"><h3>${esc(u().policy)}</h3></div><p class="idle">${esc(u().policyIdle)}</p>`;
  await refresh();
  tick();
  renderNarration(sc.title[settings.ui], '');

  try {
    await sc.run(makeDirector(r));
    r.check();
    setWaiting(null);
    STATIONS.forEach((s) => (stationState[s] = 'done'));
    activeStation = 'receipt';
    renderRail();
    $('step-count').textContent = u().done;
    $('step-title').textContent = sc.title[settings.ui];
    $('step-body').innerHTML = `${esc(u().doneBody)}${settings.playing ? ` ${esc(u().autoNext)}` : ''}
      <span class="after"><button class="link-btn" id="again">${esc(u().replay)}</button><button class="link-btn" id="onward">${esc(u().nextScenario)} →</button></span>`;
    $('dots').innerHTML = Array.from({ length: sc.steps }, () => '<span class="on"></span>').join('');
    $('narration').classList.add('finished');
    $('again').onclick = () => start(settings.scenario);
    $('onward').onclick = () => start((settings.scenario + 1) % SCENARIOS.length);
    await r.gate(7000);
    if (r === run) start((settings.scenario + 1) % SCENARIOS.length);
  } catch (error) {
    if (!(error instanceof Aborted)) {
      console.error(error);
      $('step-body').textContent = `Error: ${(error as Error).message}`;
    }
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  $('theme').innerHTML = settings.theme === 'dark' ? ICON.sun : ICON.moon;
}

export function boot() {
  const params = new URLSearchParams(location.search);
  const lang = params.get('lang');
  if (lang === 'en' || lang === 'ja') settings.ui = lang;
  const phone = params.get('phone');
  if (phone === 'en' || phone === 'ja' || phone === 'th') settings.phone = phone;
  if (params.get('autoplay') === '0') settings.playing = false;
  const speed = Number(params.get('speed'));
  if (speed > 0) settings.speed = speed;
  const theme = params.get('theme');
  settings.theme = theme === 'dark' || theme === 'light' ? theme : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  applyTheme();

  $('tabs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]');
    if (b) start(Number(b.dataset.i));
  });
  $('play').addEventListener('click', () => {
    settings.playing = !settings.playing;
    updatePlay();
    run.rearm();
  });
  $('next').addEventListener('click', () => run.next());
  $('restart').addEventListener('click', () => start(settings.scenario));
  $('theme').addEventListener('click', () => {
    settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
  });
  const pick = (id: string, apply: (v: string) => void) =>
    $(id).addEventListener('click', (e) => {
      const v = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-v]')?.dataset.v;
      if (v) apply(v);
    });
  pick('ui-lang', (v) => {
    if (v !== settings.ui) {
      settings.ui = v as UiLang;
      start(settings.scenario);
    }
  });
  pick('phone-lang', (v) => {
    if (v !== settings.phone) {
      settings.phone = v as PhoneLang;
      start(settings.scenario);
    }
  });
  pick('speed', (v) => {
    settings.speed = Number(v) || 1;
    for (const b of $('speed').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
    run.rearm();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === ' ' && !(e.target as HTMLElement).closest('button, summary')) {
      e.preventDefault();
      $('play').click();
    } else if (e.key === 'ArrowRight') run.next();
  });

  const narration = $('narration');
  new ResizeObserver(() => document.documentElement.style.setProperty('--sticky', `${narration.offsetHeight + 16}px`)).observe(narration);
  setInterval(tick, 1000);

  const sc = SCENARIOS.findIndex((s) => s.id === params.get('scenario'));
  start(sc >= 0 ? sc : 0);
}
