# Omise Agent Links+（タイ先行 / Phase 1 MVP）

> AI エージェントに**決済情報を一切渡さず**、Omise 審査済み加盟店での買い物を任せる。
> エージェントは「購入リクエスト」を出すだけ。ユーザーが Omise の決済リンクで支払うこと自体が**承認**になる。

- 位置づけ：Omise 公式プロダクト
- 最初の市場：タイ（THB・PromptPay・TrueMoney・モバイルバンキング・カード 3DS・LINE）
- Phase 1 の方針：**すべての購入をユーザーが承認する**（自動承認は Phase 2 以降。データモデルは拡張できるようにしてある）

---

## 1. なぜ作るのか：Link for agents との違い

Stripe の Link for agents（2026年4月公開、日本でも提供）は、エージェントが spend request を出し、ユーザーが Link アプリで生体認証すると、**1回限りのカード番号または Shared Payment Token** がエージェントに渡る仕組みです。

Agent Links+ は Omise が**加盟店側（アクワイアラ）でもある**ことを活かし、別の設計を取ります。

| | Link for agents | Omise Agent Links+ |
|---|---|---|
| エージェントが持つもの | 1回限りのカード番号 / トークン | **何も持たない**（リンク URL のみ。支払っても加盟店にしかお金は行かない） |
| 承認方法 | Link アプリで生体認証 | **支払いそのものが承認**（PromptPay・モバイルバンキングのアプリ承認、カード 3DS） |
| 決済手段 | カード中心 | タイのローカル決済（PromptPay、TrueMoney、モバイルバンキング、分割払い）＋カード |
| 支払先 | カードが使える店ならどこでも | **Omise が審査した加盟店だけ**（制約でもあり、信頼の源泉でもある） |
| 価格 | エージェントが提示 | **加盟店カタログから計算**（エージェントは SKU と数量だけを指定） |
| 予算管理 | 細かい制御は段階的に提供 | 初日から：1回上限・日次・月次・累計・加盟店の許可リスト・カテゴリ禁止・同時保留数 |
| 期限切れや二重の支払い | — | 締め切り後の支払いは**自動返金** |
| 返金 | 条件付きの保護（上限 $500、120日、米国のみ） | エージェントが返金リクエスト → 加盟店が実行 |
| 通知 | Link アプリ | **LINE**（タイ語が既定）。Payment Links+ も LINE 共有に対応済み |

※ Link for agents の仕様は Stripe のドキュメントと二次情報によるもの（2026年12月時点）。

---

## 2. ユーザー体験

```
ユーザー            エージェント（Claude など）      Agent Links+               Omise / 加盟店
   │  ① 委任（上限・加盟店）を設定 ──────────────▶ mandate 作成 → agent_token
   │                     │  ② search_merchants / search_products
   │                     │  ③ request_purchase(SKU, 数量, 目的) ─▶ ポリシー判定
   │                     │                                 │  範囲外 → 理由付きで却下（ユーザーには何も届かない）
   │                     │                                 │  範囲内 → 1回限り・15分で失効するリンクを作成 ─▶ Links API
   │ ◀──── ④ LINE「Claude ขออนุมัติการสั่งซื้อ ฿780.00」[ตรวจสอบและชำระเงิน]
   │  ⑤ Omise の決済ページで PromptPay 払い ─────────────────────────────────────────────▶ charge 成功
   │                                                       ◀── webhook（本文は信用せず、Omise から取り直して照合）
   │ ◀──── ⑥ LINE「ชำระเงินสำเร็จ」         │ ◀─ get_purchase_status: paid + レシート
```

---

## 3. 設計原則

1. **エージェントに決済情報を渡さない。** エージェントが持つのは、1つの委任にだけ有効な `agent_token` です。
2. **支払いが承認になる。** 承認の UI を別に作らず、Omise の決済ページ（3DS やアプリ承認を含む）をそのまま承認の場にします。
3. **価格はサーバー側で決める。** エージェントは SKU と数量だけを渡し、金額は加盟店カタログから計算します。
4. **承認待ちのリクエストも予算として確保する。** 小さなリクエストを大量に出して上限をすり抜けることを防ぎます。同時に承認待ちにできる数にも上限があります。
5. **通知は信用しない。** webhook の本文は信用しません。課金は必ずプロバイダーから取り直し、**このリンクで行われた**と確認できたものだけを反映します。加盟店アカウント内の無関係な課金には触れません。
6. **締め切り後の支払いは自動で返金する。** 期限切れ・取消後の支払い、二重の支払い、金額の不一致は自動で返金し、ユーザーに通知します。旧 Links API のようにリンクを無効化できない場合の安全網です。
7. **同時実行に強くする。** 購入ごと・委任ごとに排他制御します（同じ webhook が何度届いても1回だけ反映し、並行リクエストで上限を超えないようにする）。

---

## 4. タイ向けの仕様

- 金額はサタン（1 THB = 100）。最低金額は **฿20**（Omise の最低課金額）
- 日次・月次の上限は **Asia/Bangkok（UTC+7、夏時間なし）** の暦で区切る
- 通知は LINE Messaging API のボタンテンプレートで送る。文言はタイ語が既定で、英語・日本語にも切り替えられる
- 加盟店の決済手段：`promptpay` / `truemoney` / `mobile_banking` / `internet_banking` / `card` / `installment` / `rabbit_linepay`

---

## 5. アーキテクチャ

```
src/agent-links/
├── types.ts            ドメイン型（Mandate, PurchaseRequest, Merchant, Budget…）
├── policy.ts           純粋関数のポリシーエンジン（上限、予約分、バンコク暦）
├── service.ts          オーケストレーター（リクエスト → リンク → 照合 → 失効・取消・返金）
├── store.ts            永続化のインターフェース＋インメモリ実装
├── catalog.ts          加盟店カタログ（インメモリ / 既存の Shopify・WooCommerce・Magento 連携）
├── notifier.ts         LINE / コンソール通知（タイ語・英語・日本語）
├── providers/
│   ├── omise-links.ts  旧 Omise Links API（POST /links、single-use）— SDK の型で確認済み
│   ├── links-plus.ts   Payment Links+ アダプター — ⚠ 契約は仮定（§9 参照）
│   └── simulated.ts    デモ・テスト用の決済ページ
├── http.ts             REST API（snake_case）＋ webhook ＋ ページ
├── app.ts / server.ts  設定・組み立て・起動
├── seed.ts / demo.ts   架空のタイの加盟店と、デモのシナリオ
└── mcp/                消費者エージェント向けの MCP サーバー（stdio）

demo/agent-links/       インタラクティブデモ（上のコードをブラウザ用にバンドル）
├── engine.ts           本物のサービスをブラウザで動かすアダプター
├── scenarios.ts        6つの台本（セリフは台本、ツール結果は本物）
├── ui.ts / index.html  画面（エージェント・エンジン・スマホ）
└── crypto-shim.ts      node:crypto の代わり（SHA-256・乱数）
scripts/build-agent-links-demo.mjs → public/agent-links-demo.html（1ファイル）／ site/index.html（静的ホスティング用）
vercel.json             Vercel の設定（build:site → site/ を公開）
```

### REST API

| 対象 | メソッドとパス | 内容 |
|---|---|---|
| ユーザー | `POST /v1/users` | デモ用のサインアップ（本番は Omise / LINE ログイン） |
| | `POST /v1/mandates` | 委任を作成 → `agent_token`（表示は1回だけ） |
| | `GET /v1/mandates` / `POST /v1/mandates/:id/revoke` | 一覧と予算 / 取消（承認待ちも取り消す） |
| | `GET /v1/purchases[/:id]` | 購入履歴（イベントログ付き） |
| エージェント | `GET /v1/agent/mandate` | 委任と残りの予算 |
| | `GET /v1/agent/merchants[?q=]` | 許可された審査済み加盟店 |
| | `GET /v1/agent/merchants/:id/products` | カタログ検索 |
| | `POST /v1/agent/purchases` | 購入リクエスト（`idempotency_key` 対応）。範囲外なら `422 policy_violation` |
| | `GET /v1/agent/purchases[/:id]` | 状態・レシート・`next_step` |
| | `POST /v1/agent/purchases/:id/cancel` | 取消 |
| | `POST /v1/agent/purchases/:id/refund_request` | 返金リクエスト |
| 管理 | `POST/GET /v1/admin/merchants` | 加盟店の登録（審査フラグ・カタログ） |
| | `POST /v1/admin/purchases/:id/refund` | 返金の実行 |
| Webhook | `POST /webhooks/omise` | Omise のアカウント webhook（`charge.*`） |
| | `POST /webhooks/links-plus/:purchaseId` | Payment Links+ のリンク単位の webhook |

### MCP ツール（`npm run mcp:agent-links`）

`get_spending_mandate` / `search_merchants` / `search_products` / `request_purchase` / `get_purchase_status` / `list_purchases` / `cancel_purchase` / `request_refund`

サーバーの instructions で、エージェントに次のことを求めています。

- カード番号や OTP を聞かない
- 購入前に、加盟店・品目・合計をユーザーに示す
- 上限を回避するためにリクエストを分割しない

委任の範囲外で却下されたときは、ツールエラーではなく `rejected_by_mandate` と理由を返します。エージェントがユーザーに説明できるようにするためです。

---

## 6. 動かし方

```bash
npm install
npm run demo:links          # シナリオ全体を1プロセスで実行（シミュレーター）
npm test                    # 55 テスト（ポリシー・サービス・HTTP/MCP の E2E・プロバイダー契約・デモの台本）
```

### インタラクティブデモ

`public/agent-links-demo.html` をブラウザで開くと、エージェントとの会話、エンジンの判定、ユーザーのスマホ（LINE → Omise の決済ページ → PromptPay・銀行アプリ・TrueMoney・3-D セキュア）が並んで動きます。API サーバーを起動している場合は `http://localhost:3100/demo` でも開けます。

- ポリシーエンジン・サービス・シミュレーター・通知文面は `src/agent-links/` の本物のコードを、そのままブラウザで動かしています。ツールの結果は MCP サーバーが返すものと同じ JSON です。台本なのはエージェントのセリフだけです。
- シナリオは6つ：支払い＝承認／範囲外は届かない／承認待ちも予算を確保／加盟店審査と偽の通知／期限切れと自動返金／返金リクエスト。
- 画面の言語は英語（既定）・日本語、スマホは 英語（既定）・タイ語・日本語 を切り替えられます。再生・一時停止・次へ・速度 2×、スマホの画面を自分でタップして進めることもできます。
- URL パラメータ：`?scenario=late`、`?lang=ja`、`?phone=th`、`?autoplay=0`、`?speed=2`、`?theme=dark`。
- 静的ホスティング：`vercel.json` を用意しています。Vercel でこのリポジトリをインポートするか、リポジトリ直下で `npx vercel` を実行すると、`npm run build:site` が `site/index.html` を作り、`site` フォルダだけが公開されます（サーバーのコードはデプロイされません）。Netlify や Cloudflare Pages では、ビルドコマンド `npm run build:site`、公開ディレクトリ `site` を指定します。
- `src/agent-links/` か `demo/agent-links/` を変更したら `npm run build:demo` で作り直します。台本は `test/agent-links/demo.test.ts` で本物のエンジンに対して検証しています。

API サーバー（デモデータ付き）：

```bash
AGENT_LINKS_DEMO_AGENT_TOKEN=alk_demo npm run dev:links    # http://localhost:3100（デモは /demo）
```

Claude Desktop / Claude Code から使う場合：

```json
{
  "mcpServers": {
    "omise-agent-links": {
      "command": "npx",
      "args": ["tsx", "/path/to/omise-agent-checkout/src/agent-links/mcp/server.ts"],
      "env": { "AGENT_LINKS_API_URL": "http://localhost:3100", "AGENT_LINKS_AGENT_TOKEN": "alk_demo" }
    }
  }
}
```

Omise のテストキーで実際のリンクを作る場合は、`.env` に `OMISE_SECRET_KEY=skey_test_...` を設定し、`AGENT_LINKS_PUBLIC_URL` を公開 URL にして、Omise ダッシュボードの webhook を `…/webhooks/omise` に向けます。LINE で通知するには `LINE_CHANNEL_ACCESS_TOKEN` を設定し、ユーザーに `line_user_id` を登録します。

---

## 7. フェーズ計画

| フェーズ | 内容 |
|---|---|
| **1（この MVP）** | 毎回ユーザーが承認する。委任・ポリシー・単発リンク・LINE 通知・照合・自動返金・MCP |
| 1.5 | 永続化（MongoDB / PostgreSQL）、LINE ログインによるユーザー認証、webhook 署名の検証、配送先の加盟店への受け渡し、加盟店向けの返金レビュー画面、Payment Links+ との本接続 |
| 2 | 少額の自動承認（ポリシーによる事前承認）。保存済みの決済手段を加盟店をまたいで使うため、**規制と PCI の検討が前提**。AP2 の mandate（Verifiable Credentials）や UCP にも対応 |
| 3 | 日本への展開（PayPay、コンビニ払いのような非同期の支払いを期限まで追跡、Pay-easy） |

---

## 8. 規制・コンプライアンス（要法務確認）

- Phase 1 の支払いは、ユーザーが Omise の決済ページで加盟店に直接支払う、通常の加盟店決済です。Agent Links+ は残高を持たず、決済情報も保存しません。
- LINE のユーザー ID と購入履歴は個人データにあたるため、タイの PDPA に沿った同意と保持期間の設計が必要です。
- Phase 2 の自動承認（ユーザーが都度操作しない課金）を始める前に、タイ中央銀行（BOT）の決済関連規制への該当性を確認する必要があります。

---

## 9. Payment Links+ チームへの確認事項

`providers/links-plus.ts` は公開ドキュメントの抜粋をもとにした**仮の実装**です。本番接続の前に、次の点を確認する必要があります。

1. 認証ヘッダーの形式（現在は `Authorization: Bearer <key>` と仮定）
2. テンプレートから作るリンクで、**金額・タイトル・説明をリンクごとに上書きできるか**
3. レスポンスのどのフィールドに決済ページの URL が入るか
4. リンクを無効化するエンドポイントのパスとメソッド
5. リンク単位の webhook（`custom_webhook`）のペイロード形式と署名
6. Payment Links+ 経由でできた Omise の charge に、`link` か `metadata.purchase_id` が付くか（**安全な照合のために必須**）
7. `expiry` を過ぎたら Payment Links+ 側で支払いを拒否するか
8. リンクごとに決済手段を制限できるか（例：PromptPay だけ）
9. 公式プロダクトとして、加盟店ごとの API アクセスを社内でどう取得するか

## 10. 既知の制約（MVP）

- ストアはインメモリで、単一プロセス前提です（排他制御もプロセス内だけ）。
- 旧 Links API の `DELETE /links/:id` は未検証です。無効化できない場合は、締め切り後の支払いを自動返金し、7日間ポーリングで監視します。
- Omise の webhook の署名検証は未実装です。課金を取り直して照合することで代わりに担保しています。
- ユーザー認証はデモ用のトークンです。
- 既存の（旧）チェックアウト側のコードには、以前からある TypeScript の型エラーが 15 件残っています。Agent Links+ のコードには型エラーはありません。
