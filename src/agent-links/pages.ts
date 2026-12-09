import type { SimulatedLink } from './providers/simulated.js';
import type { PurchaseRequest } from './types.js';
import { formatMoney } from './util.js';

const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --fg:#1d2433; --muted:#5b6475; --line:#d9dee7; --bg:#f5f7fa; --card:#fff; --accent:#1a56f0; --ok:#0f7b3f; --warn:#a15c00; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8ebf1; --muted:#a3abba; --line:#323a48; --bg:#12161d; --card:#1a2029; --accent:#6d93ff; --ok:#4cc38a; --warn:#f0b35b; } }
  * { box-sizing: border-box; }
  body { margin:0; font:16px/1.5 system-ui, -apple-system, "Noto Sans Thai", "Noto Sans JP", sans-serif; background:var(--bg); color:var(--fg); }
  main { max-width:440px; margin:0 auto; padding:24px 16px 48px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px; }
  .banner { font-size:13px; color:var(--warn); border:1px dashed var(--warn); border-radius:8px; padding:8px 12px; margin-bottom:16px; }
  h1 { font-size:20px; margin:0 0 4px; }
  .muted { color:var(--muted); font-size:14px; }
  table { width:100%; border-collapse:collapse; margin:16px 0; font-size:15px; }
  td { padding:6px 0; border-bottom:1px solid var(--line); }
  td:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  .total td { border-bottom:none; font-weight:600; font-size:18px; }
  button { width:100%; padding:12px; margin-top:8px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); font:inherit; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .status { font-weight:600; }
  .status.ok { color:var(--ok); } .status.warn { color:var(--warn); }
  .purpose { background:var(--bg); border-radius:8px; padding:10px 12px; font-size:14px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

/** Stand-in for the Omise hosted payment page (simulated provider only). */
export function renderSimulatedPayPage(link: SimulatedLink, purchase: PurchaseRequest | null, notice?: string): string {
  const amount = formatMoney(link.input.amount, link.input.currency);
  const paid = link.charges.some((c) => c.status === 'successful');
  const expired = new Date(link.input.expiresAt).getTime() <= Date.now();
  const rows = (purchase?.items ?? [])
    .map((i) => `<tr><td>${escapeHtml(i.name)} × ${i.quantity}</td><td>${escapeHtml(formatMoney(i.amount, 'THB'))}</td></tr>`)
    .join('');

  let actions: string;
  if (paid) {
    actions = `<p class="status ok">ชำระเงินแล้ว · Paid</p>`;
  } else if (link.disabled) {
    actions = `<p class="status warn">ลิงก์นี้ถูกปิดแล้ว · This link has been closed</p>`;
  } else {
    const methods: Array<[string, string]> = [
      ['promptpay', 'PromptPay QR'],
      ['truemoney', 'TrueMoney Wallet'],
      ['mobile_banking_scb', 'Mobile Banking (SCB)'],
      ['card', 'Card (3-D Secure)'],
    ];
    actions = `
      ${expired ? '<p class="status warn">ลิงก์หมดอายุแล้ว · This link has expired (a payment now will be refunded automatically)</p>' : ''}
      <form method="post">
        ${methods
          .map(
            ([value, label], idx) =>
              `<button class="${idx === 0 ? 'primary' : ''}" name="method" value="${value}">Pay ${escapeHtml(amount)} · ${escapeHtml(label)}</button>`
          )
          .join('')}
      </form>
      <form method="post"><input type="hidden" name="outcome" value="failed"><button name="method" value="card">Simulate a declined card</button></form>`;
  }

  return layout(
    `Pay ${amount} · ${link.input.merchantName}`,
    `<div class="banner">SIMULATED Omise payment page — no real money moves.</div>
     <div class="card">
       <h1>${escapeHtml(link.input.merchantName)}</h1>
       <div class="muted">ref ${escapeHtml(link.input.purchaseId)} · expires ${escapeHtml(new Date(link.input.expiresAt).toLocaleString('en-GB', { timeZone: 'Asia/Bangkok' }))} (Bangkok)</div>
       ${notice ? `<p class="status warn">${escapeHtml(notice)}</p>` : ''}
       ${purchase ? `<p class="purpose"><strong>${escapeHtml(purchase.agentName)}</strong>: ${escapeHtml(purchase.purpose)}</p>` : ''}
       <table>${rows}<tr class="total"><td>ยอดรวม · Total</td><td>${escapeHtml(amount)}</td></tr></table>
       ${actions}
     </div>`
  );
}

/** Return URL after paying on the hosted page. */
export function renderCompletePage(purchase: PurchaseRequest | null): string {
  if (!purchase) return layout('Not found', `<div class="card"><h1>Purchase not found</h1></div>`);
  const ok = purchase.status === 'paid';
  return layout(
    ok ? 'Payment complete' : 'Purchase status',
    `<div class="card">
       <h1>${ok ? 'ชำระเงินสำเร็จ · Payment complete' : 'สถานะคำสั่งซื้อ · Purchase status'}</h1>
       <p class="status ${ok ? 'ok' : 'warn'}">${escapeHtml(purchase.status)}</p>
       <p>${escapeHtml(purchase.merchantName)} · ${escapeHtml(formatMoney(purchase.amount, purchase.currency))}</p>
       <p class="muted">You can return to your agent. คุณสามารถกลับไปที่เอเจนต์ของคุณได้</p>
     </div>`
  );
}
