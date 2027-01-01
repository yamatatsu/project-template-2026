# @icasu/iac

このアプリの AWS CDK（TypeScript）インフラ。スタックは2つ:

| スタック            | リソース                                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Icasu-<Stage>-Db`  | Aurora **DSQL** クラスタ（サーバーレスな分散 Postgres）+ マイグレーション **Trigger**                                                              |
| `Icasu-<Stage>-Web` | **Cognito**、**S3 + CloudFront**（静的 SPA）、**Lambda Web Functions**（API）、**DynamoDB**（セッション）、**S3**（ファイル管理の実体。CORS 付き） |

## アーキテクチャ

```
                         ┌──────────────────────── CloudFront ─────────────────────────┐
   Browser ── HTTPS ──▶  │  default behavior  ─────────────────▶  S3 (private, OAC)     │
                         │    └─ CF Function: SPA fallback → index.html                 │
                         │  /api/*, /auth/*   ── OAC (SigV4) ──▶  Lambda Web Function   │
                         │    └─ CF Function: strip /api prefix   (IamAuth, Hono)       │
                         └──────────────────────────────────────────────────┬──────────┘
                                                                             │ IAM token
                                                                             ▼
                                                                      Aurora DSQL
```

API と静的コンテンツは**単一オリジン**を共有する: CloudFront は `/api/*`・`/auth/*` を Web Function の
エンドポイントへ転送し（`/api` プレフィックスは CloudFront Function で除去）、それ以外はすべて S3 へ
向ける。これはフロントエンドの構成と一致しており、RPC クライアントは本番で既に `/api` を向いている
（`apps/frontend/src/shared/api/index.ts`）。Web Function はローカル開発と _同じ_ Node サーバ
（`apps/backend/src/index.ts`）を実行する。

エンドポイントは `IamAuth` で、CloudFront が OAC で署名したリクエストだけを受け付ける（リソースベース
ポリシーでこの distribution に限定）。エンドポイントのドメインを直接叩いても拒否されるので、CloudFront が
唯一の入口になる（[ADR 0011](../../docs/adr/0011-lambda-web-functions.md)）。

CloudFront / Cognito / ファイル用バケットに依存する設定（OIDC 設定・`APP_BASE_URL`・`S3_BUCKET`）は
revision の環境変数ではなく Secrets Manager の設定シークレットに置き、API が起動時に読む。revision の
環境変数に入れるとデプロイ時の依存が循環するため（理由は ADR 0011）。

**ファイル管理機能だけは例外**（[`docs/specs/file-storage.md`](../../docs/specs/file-storage.md)）:
アップロード / ダウンロードはブラウザと専用の S3 バケット（`Files` construct）を presigned URL で
直結し、API はバイトを中継しない。このアプリで唯一のクロスオリジンリクエストになるため、
バケットに CORS（`allowedOrigins: [cdn.appUrl]`）を設定してある。

## 前提条件

- CDK 用に bootstrap 済みの AWS アカウント: `vp -C apps/iac exec cdk bootstrap`
- 環境に認証情報があること（`AWS_PROFILE` / `AWS_REGION` または SSO）。
- CDK は Node のネイティブ TS サポートでアプリを実行する（`node src/app.ts`、`cdk.json` 参照）。
  バックエンドが `.ts` を直接実行するのと同じ方式で、ts-node は不要。

## デプロイ

```sh
# from the repo root
vp run cdk:diff                   # preview
vp run cdk:deploy                 # deploy both stacks (dev)

# build + upload the SPA in one go: the Web stack auto-uploads
# apps/frontend/dist if it exists, and invalidates CloudFront.
vp run @icasu/frontend#build && vp run cdk:deploy
```

`index.html` は `no-cache`、ハッシュ付きの `assets/` は 1 年の `immutable` で配信する。デプロイ前から開いて
いるタブが古いアセットを読めるよう、**`assets/` の古いファイルは消さない**（掃除の仕組みは無く、デプロイの
たびに増える）。

## 設定

ランタイム入力は環境変数 `STAGE` のみ（`dev`・`prod`・未設定 → `dev`）。それ以外の値
（`region`・`account`・`stackPrefix`）は [`src/config.ts`](src/config.ts) に stage ごとの
定数（`devConfig` / `prodConfig`）として定義してある — 変更はそこで行う。

認証は **RFC 10017 の BFF パターン**を採用する: Lambda（Hono）が confidential な OAuth クライアントとして
Cognito の認可コード + PKCE フローを実行し、トークンは DynamoDB に保存、ブラウザには HttpOnly
なセッション Cookie だけを渡す。エッジでの JWT 検証は使わない — 認証は Hono の
セッションミドルウェアが担う。

```sh
STAGE=prod cdk deploy --all
```

## 採用した前提（必要なら変更する）

構築依頼を対話的に確認できなかったため、妥当なデフォルトとして以下を選択した:

1. **リージョンは `ap-northeast-1`（東京）、単一環境。** マルチリージョン DSQL は
   構成していない。基本的な環境分割は `src/config.ts` の stage ごとの定数でカバーする。
2. **API は Lambda Web Functions（`HomeRegion` エンドポイント 1 つ）** — 根拠は
   [ADR 0011](../../docs/adr/0011-lambda-web-functions.md)。
3. **`/api` プレフィックスは CloudFront で除去**（CloudFront Function）。これにより
   バックエンドはルートパス（`/tasks`）のまま提供でき、Hono に `basePath` は不要。
4. **認証は RFC 10017 の BFF パターン（エッジでの JWT 検証なし）。** API（Hono）は
   confidential な OAuth クライアントで、Cognito の認可コード + PKCE フローを実行し、
   トークンは DynamoDB に保持、ブラウザには HttpOnly なセッション Cookie のみを渡す —
   ブラウザは JWT を一切持たない。
5. **カスタムドメイン / ACM 証明書なし** — CloudFront のデフォルトドメインを使う。

## スキーマのマイグレーション

`Icasu-<Stage>-Db` にはマイグレーション用の Lambda + CDK `Trigger`
（[`src/stacks/db/migration.ts`](src/stacks/db/migration.ts)）が含まれ、`cdk deploy` の中で
`packages/db` の drizzle マイグレーションを DSQL へ自動適用する。手動適用は不要。

- マイグレーション SQL は Lambda バンドルに同梱される。SQL に変更がなければ Trigger は
  再実行されず、デプロイに影響しない。
- マイグレーションが失敗するとデプロイ自体が失敗する。適用済みの DDL はロールバック
  されない（forward-only 運用）。
- `WebStack` は `DbStack` に依存するため、新しいアプリコードが公開される前にスキーマ適用が
  完了する。

スキーマのルール（DSQL 互換。`pgEnum` は使わない・参照には外部キーを張る・1 トランザクション 1 DDL など）と
ランナーの設計は [`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md) を参照。
ランタイムの接続自体（IAM トークン認証、SSL）は `DSQL_ENDPOINT` が設定されていれば
`packages/db/src/client.ts` が処理する。
