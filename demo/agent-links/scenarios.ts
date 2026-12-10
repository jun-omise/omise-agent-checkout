/**
 * Storyboards for the demo. The agent's lines are scripted; every tool call
 * goes to the real engine and its result drives what happens next.
 */

export type Station = 'agent' | 'policy' | 'link' | 'user' | 'verify' | 'receipt';
export type Method = 'promptpay' | 'truemoney' | 'mobile_banking' | 'card';

export interface Director {
  t(ja: string, en: string): string;
  /** Narration checkpoint; moves the token on the route. */
  step(title: string, body: string, station: Station): Promise<void>;
  user(text: string): Promise<void>;
  agent(text: string): Promise<void>;
  /** Calls a tool on the real engine and shows the call and its JSON result. */
  tool(name: string, args?: Record<string, unknown>): Promise<any>;
  waiting(text: string | null): void;
  /** The user taps the LINE card and pays on the hosted page. */
  approve(purchaseId: string, method: Method): Promise<string>;
  /** Pays without walking through the phone screens (for set-up). */
  payQuietly(purchaseId: string, method: Method): Promise<void>;
  phoneNote(text: string): void;
  timeJump(minutes: number): Promise<void>;
  forgeWebhook(purchaseId: string): Promise<void>;
  merchantRefund(purchaseId: string): Promise<void>;
}

export interface Scenario {
  id: string;
  title: { ja: string; en: string };
  steps: number;
  /** Mirror the classic Links API, whose links cannot be disabled. */
  linksCanBeClosed: boolean;
  run(d: Director): Promise<void>;
}

const COFFEE = 'mch_demo_ratchada_roasters';
const STATIONERY = 'mch_demo_sukhumvit_stationery';
const TRIPS = 'mch_demo_andaman_day_trips';
const UNVERIFIED = 'mch_demo_unverified_gadgets';

export const METHOD_NAMES: Record<string, { ja: string; en: string }> = {
  promptpay: { ja: 'PromptPay', en: 'PromptPay' },
  truemoney: { ja: 'TrueMoney Wallet', en: 'TrueMoney Wallet' },
  mobile_banking: { ja: 'モバイルバンキング', en: 'mobile banking' },
  card: { ja: 'カード（3-D セキュア）', en: 'card with 3-D Secure' },
};

const methodName = (d: Director, method?: string | null) => {
  const m = METHOD_NAMES[method ?? ''];
  return m ? d.t(m.ja, m.en) : method ?? '';
};

export const SCENARIOS: Scenario[] = [
  {
    id: 'basic',
    title: { ja: '支払い＝承認', en: 'Paying is approving' },
    steps: 7,
    linksCanBeClosed: true,
    async run(d) {
      await d.step(
        d.t('Claude が持っているのは委任だけ', 'The agent holds a mandate, not a card'),
        d.t(
          'ユーザーは「1回 ฿3,000・1日 ฿5,000・月 ฿20,000、審査済み加盟店のみ」という委任を Claude に渡しています。Claude の手元にあるのは、この委任専用のトークンだけです。',
          'The user gave Claude a mandate: ฿3,000 per purchase, ฿5,000 a day, ฿20,000 a month, verified merchants only. All Claude holds is a token for that mandate.'
        ),
        'agent'
      );
      await d.user(d.t('来週分のコーヒー豆を2袋頼んでおいて。いつもの浅煎りで。', 'Order two bags of coffee beans for next week. The usual light roast.'));
      await d.tool('get_spending_mandate');

      await d.step(
        d.t('審査済みの加盟店から探す', 'Shop only where Omise has verified the merchant'),
        d.t('検索に出てくるのは Omise の審査を通った加盟店だけ。価格は加盟店のカタログが決め、Claude は SKU と数量を選ぶだけです。', 'Search only returns merchants that passed Omise review. Prices come from the merchant catalog; Claude only picks SKUs and quantities.'),
        'agent'
      );
      const merchants = await d.tool('search_merchants', { query: 'coffee' });
      const merchant = merchants.data[0];
      const products = await d.tool('search_products', { merchant_id: merchant.id, query: 'arabica' });
      const product = products.data[0];
      await d.agent(
        d.t(
          `${merchant.name} の「${product.name}」を2袋、合計 ฿780.00 で手配します。あなたに承認をお願いしますね。`,
          `I'll get two bags of "${product.name}" from ${merchant.name}, ฿780.00 in total. I'll ask you to approve it.`
        )
      );

      await d.step(
        d.t('委任の範囲内かを判定', 'Checked against the mandate'),
        d.t('金額はサーバーがカタログから計算します。上限、加盟店、承認待ちの件数まで7項目を確認してから、初めてユーザーに届きます。', 'The server prices the order from the catalog, then checks seven rules: limits, merchant and pending requests. Only then does anything reach the user.'),
        'policy'
      );
      const purchase = await d.tool('request_purchase', {
        merchant_id: COFFEE,
        items: [{ sku: product.sku, quantity: 2 }],
        purpose: d.t('来週分のコーヒー豆（浅煎り）', 'Coffee beans for next week (light roast)'),
        idempotency_key: 'coffee-next-week',
      });

      await d.step(
        d.t('1回限りのリンクを LINE で届ける', 'A single-use link arrives on LINE'),
        d.t('15分で失効し、この加盟店にしか支払えないリンクです。Claude がリンクを見ても、お金を動かすことはできません。', 'It expires in 15 minutes and can only pay this merchant. Seeing the link does not let Claude move money.'),
        'link'
      );
      d.waiting(d.t('ユーザーの承認（支払い）を待っています', 'Waiting for the user to approve by paying'));
      await d.agent(d.t('LINE に承認リクエストを送りました。お支払いが済んだ時点で注文が確定します。', 'I sent the approval request to your LINE. The order is placed once you pay.'));

      await d.step(
        d.t('支払いそのものが承認', 'Paying is the approval'),
        d.t('ユーザーは Omise の決済ページで PromptPay を選び、銀行アプリで確認します。別の承認画面はありません。', 'The user picks PromptPay on the Omise page and confirms in their banking app. There is no separate approval screen.'),
        'user'
      );
      await d.approve(purchase.id, 'promptpay');

      await d.step(
        d.t('Omise に照会してから確定', 'Confirmed only after asking Omise'),
        d.t('webhook の中身は信用しません。Omise から課金を取り直し、このリンクで支払われたと確かめてから反映します。', 'The webhook body is not trusted. The charge is fetched again from Omise and must belong to this link before anything changes.'),
        'verify'
      );
      const status = await d.tool('get_purchase_status', { purchase_id: purchase.id });
      d.waiting(null);

      await d.step(
        d.t('Claude に届くのはレシートだけ', 'The agent gets a receipt, nothing more'),
        d.t('カード番号、銀行のログイン情報、OTP に、Claude は一度も触れていません。', 'Claude never touched a card number, a bank login or an OTP.'),
        'receipt'
      );
      await d.agent(
        d.t(
          `お支払いを確認しました。${methodName(d, status.receipt?.method)} で ${status.receipt?.amount_display}。${merchant.name} から発送されます。`,
          `Payment confirmed: ${status.receipt?.amount_display} by ${methodName(d, status.receipt?.method)}. ${merchant.name} will ship it.`
        )
      );
    },
  },
  {
    id: 'limits',
    title: { ja: '範囲外は届かない', en: 'Out of bounds never reaches you' },
    steps: 5,
    linksCanBeClosed: true,
    async run(d) {
      await d.step(
        d.t('上限を超える依頼', 'A request over the limit'),
        d.t('1回の上限は ฿3,000。それを超える注文を頼まれたらどうなるかを見ます。', 'The per-purchase limit is ฿3,000. Here is what happens when the agent is asked for more.'),
        'agent'
      );
      await d.user(d.t('チーム用に USB-C ハブを3つ買っておいて。', 'Buy three USB-C hubs for the team.'));
      const merchants = await d.tool('search_merchants', { query: 'office' });
      const products = await d.tool('search_products', { merchant_id: merchants.data[0].id, query: 'hub' });
      const hub = products.data[0];
      await d.agent(d.t(`${merchants.data[0].name} の USB-C ハブ（${hub.price_display}）を3つで申請します。`, `Requesting three USB-C hubs (${hub.price_display}) from ${merchants.data[0].name}.`));

      await d.step(
        d.t('委任の外なので、ユーザーには送らない', 'Outside the mandate, so nothing is sent'),
        d.t('合計 ฿3,870 は1回の上限を超えます。リクエストは却下され、ユーザーの LINE には何も届きません。', '฿3,870 exceeds the per-purchase limit. The request is rejected and nothing reaches the user’s LINE.'),
        'policy'
      );
      await d.tool('request_purchase', {
        merchant_id: STATIONERY,
        items: [{ sku: hub.sku, quantity: 3 }],
        purpose: d.t('チーム用の USB-C ハブ', 'USB-C hubs for the team'),
      });
      d.phoneNote(d.t('通知なし：委任の範囲外のリクエストは届きません', 'No notification: requests outside the mandate never arrive'));
      await d.agent(
        d.t(
          '1回の上限 ฿3,000 を超えるため（合計 ฿3,870）、リクエストは送られませんでした。上限を回避するために分割はしません。2つに減らすか、ウォレットで上限を変更してください。',
          'At ฿3,870 this is over your ฿3,000 per-purchase limit, so nothing was sent. I won’t split it to get around the limit. Shall I buy two, or will you raise the limit in your wallet?'
        )
      );

      await d.step(
        d.t('範囲内に収めて申請し直す', 'Within the mandate, it goes through'),
        d.t('2つなら ฿2,580。7項目すべてを満たすので、1回限りのリンクが LINE に届きます。', 'Two hubs come to ฿2,580. All seven checks pass and a single-use link goes to LINE.'),
        'policy'
      );
      await d.user(d.t('じゃあ2つで。', 'Two is fine.'));
      const purchase = await d.tool('request_purchase', {
        merchant_id: STATIONERY,
        items: [{ sku: hub.sku, quantity: 2 }],
        purpose: d.t('チーム用の USB-C ハブ（2つ）', 'USB-C hubs for the team (two)'),
      });
      d.waiting(d.t('ユーザーの承認（支払い）を待っています', 'Waiting for the user to approve by paying'));

      await d.step(
        d.t('モバイルバンキングで支払う', 'Paid with mobile banking'),
        d.t('タイで日常的に使われるモバイルバンキングでも、アプリでの確認がそのまま承認になります。', 'Mobile banking, which most people in Thailand use every day, works the same way: confirming in the bank app is the approval.'),
        'user'
      );
      await d.approve(purchase.id, 'mobile_banking');

      await d.step(
        d.t('照会して確定、レシートを返す', 'Verified, then a receipt'),
        d.t('Omise に照会して支払いを確定し、Claude にはレシートだけが返ります。', 'Omise confirms the charge and Claude receives only the receipt.'),
        'receipt'
      );
      const status = await d.tool('get_purchase_status', { purchase_id: purchase.id });
      d.waiting(null);
      await d.agent(d.t(`USB-C ハブ2つ、${status.receipt?.amount_display} のお支払いを確認しました。`, `Two USB-C hubs, ${status.receipt?.amount_display}, paid.`));
    },
  },
  {
    id: 'fanout',
    title: { ja: '承認待ちも予算を確保', en: 'Pending requests hold budget' },
    steps: 5,
    linksCanBeClosed: true,
    async run(d) {
      await d.step(
        d.t('小分けにしても上限は抜けられない', 'Splitting does not beat the limit'),
        d.t('1枚 ฿2,400 のツアーを3枚、別々のリクエストで頼まれます。1日の上限は ฿5,000 です。', 'The agent is asked for three ฿2,400 tickets as separate requests. The daily limit is ฿5,000.'),
        'agent'
      );
      await d.user(d.t('土曜の島ツアー、大人3人分を1枚ずつ別々に申し込んで。', 'Book Saturday’s island trip for three adults, one ticket per request.'));
      const merchants = await d.tool('search_merchants', { query: 'trip' });
      const products = await d.tool('search_products', { merchant_id: merchants.data[0].id, query: 'adult' });
      const ticket = products.data[0];

      await d.step(
        d.t('承認待ちの金額は「確保済み」になる', 'Requests awaiting approval reserve budget'),
        d.t('1枚目と2枚目は範囲内。まだ支払われていなくても、承認待ちの ฿4,800 は予算から確保されます（縞模様）。', 'Tickets one and two fit. Although unpaid, the ฿4,800 awaiting approval is reserved from the budget (striped).'),
        'policy'
      );
      const first = await d.tool('request_purchase', { merchant_id: TRIPS, items: [{ sku: ticket.sku, quantity: 1 }], purpose: d.t('土曜の島ツアー（1人目）', 'Saturday island trip (guest 1)') });
      const second = await d.tool('request_purchase', { merchant_id: TRIPS, items: [{ sku: ticket.sku, quantity: 1 }], purpose: d.t('土曜の島ツアー（2人目）', 'Saturday island trip (guest 2)') });

      await d.step(
        d.t('3枚目は1日の上限で止まる', 'The third ticket hits the daily limit'),
        d.t('残りは ฿200。3枚目はユーザーに届く前に却下されます。', 'Only ฿200 is left today, so the third request is rejected before it reaches the user.'),
        'policy'
      );
      await d.tool('request_purchase', { merchant_id: TRIPS, items: [{ sku: ticket.sku, quantity: 1 }], purpose: d.t('土曜の島ツアー（3人目）', 'Saturday island trip (guest 3)') });
      await d.agent(
        d.t(
          '3枚目は、承認待ちの2枚（฿4,800）で今日の上限 ฿5,000 がほぼ埋まっているため申請できませんでした。',
          'The third ticket was refused: the two awaiting approval (฿4,800) take up almost all of today’s ฿5,000.'
        )
      );

      await d.step(
        d.t('取り消すとリンクが閉じ、予算が戻る', 'Cancelling closes the link and frees the budget'),
        d.t('ユーザーの指示で2枚目を取り消します。リンクは閉じられ、LINE に取消の通知が届きます。', 'At the user’s request the agent cancels ticket two. Its link closes and LINE shows the cancellation.'),
        'link'
      );
      await d.user(d.t('今回は1人で行く。2枚目は取り消して。', 'I’ll go alone this time. Cancel the second one.'));
      await d.tool('cancel_purchase', { purchase_id: second.id });
      d.waiting(d.t('1枚目の支払いを待っています', 'Waiting for ticket one to be paid'));

      await d.step(
        d.t('残った1枚を TrueMoney で支払う', 'The remaining ticket, paid with TrueMoney'),
        d.t('電子ウォレットでも、ウォレット側の確認が承認になります。', 'With an e-wallet, confirming in the wallet is the approval.'),
        'user'
      );
      await d.approve(first.id, 'truemoney');
      const status = await d.tool('get_purchase_status', { purchase_id: first.id });
      d.waiting(null);
      await d.agent(d.t(`島ツアー1枚、${status.receipt?.amount_display} のお支払いを確認しました。`, `One island ticket, ${status.receipt?.amount_display}, paid.`));
    },
  },
  {
    id: 'trust',
    title: { ja: '加盟店審査と偽の通知', en: 'Verified merchants, forged webhooks' },
    steps: 5,
    linksCanBeClosed: true,
    async run(d) {
      await d.step(
        d.t('審査を通っていない加盟店には払えない', 'No payments to unverified merchants'),
        d.t('ユーザーが見つけた安いイヤホンの店は、Omise の審査を通っていません。', 'The cheap earbuds the user found are sold by a shop that has not passed Omise review.'),
        'agent'
      );
      await d.user(d.t('このワイヤレスイヤホン安いから買って（Unverified Gadget Hub）。', 'These wireless earbuds from Unverified Gadget Hub are cheap. Buy a pair.'));
      await d.tool('search_merchants', { query: 'gadget' });
      await d.tool('request_purchase', {
        merchant_id: UNVERIFIED,
        items: [{ sku: 'UG-EARBUDS', quantity: 1 }],
        purpose: d.t('ワイヤレスイヤホン', 'Wireless earbuds'),
      });
      await d.agent(d.t('このお店は Omise の審査を通っていないため、私からは支払えません。審査済みのお店で探しましょうか。', 'That shop hasn’t passed Omise review, so I can’t pay it. Shall I look at verified shops instead?'));

      await d.step(
        d.t('いつもの注文を申請', 'A normal order'),
        d.t('審査済みの加盟店のドリップバッグは範囲内なので、リンクが届きます。', 'Drip bags from a verified merchant are within the mandate, so a link is sent.'),
        'link'
      );
      await d.user(d.t('じゃあ、いつものドリップバッグを。', 'Then just the usual drip bags.'));
      const purchase = await d.tool('request_purchase', {
        merchant_id: COFFEE,
        items: [{ sku: 'RR-DRIP-10', quantity: 1 }],
        purpose: d.t('いつものドリップバッグ', 'The usual drip bags'),
      });
      d.waiting(d.t('ユーザーの承認（支払い）を待っています', 'Waiting for the user to approve by paying'));

      await d.step(
        d.t('偽の「支払い完了」webhook は無視される', 'A forged “paid” webhook is ignored'),
        d.t('何者かが「支払い済み」の webhook を送りつけます。Omise に照会すると該当する課金が存在しないため、状態は変わりません。', 'Someone posts a fake “charge complete” webhook. Omise has no such charge, so nothing changes.'),
        'verify'
      );
      await d.forgeWebhook(purchase.id);

      await d.step(
        d.t('本物の支払いはカード＋3-D セキュア', 'The real payment: card with 3-D Secure'),
        d.t('カード情報を入力するのはユーザー本人で、Omise の決済ページの中だけです。', 'The card is entered by the user, on the Omise page only.'),
        'user'
      );
      await d.approve(purchase.id, 'card');

      await d.step(
        d.t('照会して確定', 'Verified with Omise'),
        d.t('今度は Omise に本物の課金があり、このリンクで支払われているので確定します。', 'This time Omise has a real charge made through this link, so it is applied.'),
        'receipt'
      );
      const status = await d.tool('get_purchase_status', { purchase_id: purchase.id });
      d.waiting(null);
      await d.agent(d.t(`ドリップバッグ ${status.receipt?.amount_display} のお支払いを確認しました。`, `Drip bags, ${status.receipt?.amount_display}, paid.`));
    },
  },
  {
    id: 'late',
    title: { ja: '期限切れと自動返金', en: 'Expiry and automatic refunds' },
    steps: 5,
    linksCanBeClosed: false,
    async run(d) {
      await d.step(
        d.t('15分で失効するリンク', 'Links that expire in 15 minutes'),
        d.t('このシナリオでは、旧 Links API と同じく、Omise 側でリンクを無効化できない前提です。', 'This scenario assumes the link cannot be switched off at Omise, as with today’s Links API.'),
        'link'
      );
      await d.user(d.t('コールドブリューを6本頼んで。', 'Order a six-pack of cold brew.'));
      const purchase = await d.tool('request_purchase', {
        merchant_id: COFFEE,
        items: [{ sku: 'RR-COLDBREW-6', quantity: 1 }],
        purpose: d.t('コールドブリュー6本', 'Six bottles of cold brew'),
      });
      d.waiting(d.t('ユーザーの承認（支払い）を待っています', 'Waiting for the user to approve by paying'));

      await d.step(
        d.t('支払われないまま期限切れ', 'Nobody pays; the request expires'),
        d.t('16分が経過。リクエストは期限切れになり、確保していた予算も戻ります。', 'Sixteen minutes pass. The request expires and its reserved budget is released.'),
        'link'
      );
      await d.timeJump(16);
      await d.tool('get_purchase_status', { purchase_id: purchase.id });
      d.waiting(null);
      await d.agent(d.t('期限内にお支払いがなかったので、リクエストは失効しました。お金は動いていません。', 'The request wasn’t paid in time, so it expired. No money moved.'));

      await d.step(
        d.t('あとから古いリンクで払ってしまったら', 'What if the old link is paid later?'),
        d.t('ユーザーが古い LINE のボタンから支払ってしまいます。決済ページには期限切れの警告が出ています。', 'The user pays from the old LINE button anyway. The page warns that the request has expired.'),
        'user'
      );
      await d.approve(purchase.id, 'promptpay');

      await d.step(
        d.t('締め切り後の支払いは自動で返金', 'Late payments are refunded automatically'),
        d.t('ユーザーは承認期限を過ぎていたので、この支払いは承認として扱いません。自動で返金し、LINE で知らせます。', 'The payment arrived after the deadline, so it does not count as approval. It is refunded and the user is told on LINE.'),
        'verify'
      );
      await d.tool('get_purchase_status', { purchase_id: purchase.id });

      await d.step(
        d.t('Claude にも経緯が見える', 'The agent sees what happened'),
        d.t('ステータスには late_payments と auto_refunded が記録され、Claude はユーザーに説明できます。', 'The status records late_payments with auto_refunded, so the agent can explain it to the user.'),
        'receipt'
      );
      await d.agent(d.t('失効後に届いた ฿540.00 のお支払いは、自動で返金されています。必要ならもう一度リクエストします。', 'The ฿540.00 paid after expiry has been refunded automatically. I can send a new request if you still want it.'));
    },
  },
  {
    id: 'refund',
    title: { ja: '返金リクエスト', en: 'Refund requests' },
    steps: 4,
    linksCanBeClosed: true,
    async run(d) {
      await d.step(
        d.t('支払い済みの注文から始まります', 'Starting from a paid order'),
        d.t('Ratchada Roasters のコーヒー豆2袋（฿780.00）は、すでに PromptPay で支払われています。', 'Two bags of coffee from Ratchada Roasters (฿780.00) were already paid with PromptPay.'),
        'receipt'
      );
      const purchase = await d.tool('request_purchase', {
        merchant_id: COFFEE,
        items: [{ sku: 'RR-ARABICA-250', quantity: 2 }],
        purpose: d.t('来週分のコーヒー豆', 'Coffee beans for next week'),
      });
      await d.payQuietly(purchase.id, 'promptpay');
      await d.user(d.t('届いた豆、1袋が破れてた。', 'One of the bags arrived torn.'));

      await d.step(
        d.t('Claude は返金を「リクエスト」する', 'The agent files a refund request'),
        d.t('Phase 1 では、エージェントは返金を実行できません。理由と金額を添えて加盟店にリクエストします。', 'In Phase 1 the agent cannot refund on its own. It asks the merchant, with a reason and an amount.'),
        'agent'
      );
      await d.tool('request_refund', { purchase_id: purchase.id, reason: d.t('1袋が破れて届いた', 'One bag arrived torn'), amount: 39000 });
      await d.agent(d.t('1袋分（฿390.00）の返金をお店にリクエストしました。', 'I asked the shop to refund one bag (฿390.00).'));

      await d.step(
        d.t('加盟店が確認して返金', 'The merchant reviews and refunds'),
        d.t('加盟店がリクエストを確認して返金します。ユーザーには LINE で知らせが届きます。', 'The merchant approves the request and the refund goes through. The user is told on LINE.'),
        'verify'
      );
      await d.merchantRefund(purchase.id);

      await d.step(
        d.t('予算にも反映', 'Budget reflects the refund'),
        d.t('返金された分は、今日と今月の使用額から差し引かれます。', 'The refunded amount comes off what has been spent today and this month.'),
        'receipt'
      );
      const status = await d.tool('get_purchase_status', { purchase_id: purchase.id });
      await d.agent(d.t(`฿${(status.refunded_amount / 100).toFixed(2)} が返金されました。残りの1袋はそのままお使いください。`, `฿${(status.refunded_amount / 100).toFixed(2)} has been refunded. You can keep the other bag.`));
    },
  },
];
