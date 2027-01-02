# project-template-2026

TypeScript モノレポのテンプレート。Node.js 上の Hono バックエンドと React/Vite フロントエンドを、
Hono RPC クライアントによるエンドツーエンドの型安全性でつなぐ。

サンプルとして**認証付きのタスク管理アプリ**が動く状態で入っている。認証は OAuth 2.0 の
authorization code + PKCE を RFC 10017 の BFF パターンで実装しており、ブラウザには
トークンを一切渡さない。インフラは AWS CDK で、Aurora DSQL・Lambda・CloudFront・Cognito に
デプロイできる。

## 技術スタック

| 領域           | 採用技術                                                                 |
| -------------- | ------------------------------------------------------------------------ |
| ランタイム     | Node.js v24（ネイティブの TypeScript 型ストリッピング）                  |
| モノレポ       | pnpm workspaces（`apps/*`, `packages/*`）                                |
| ツールチェーン | Vite+（`vp`）— Node / pnpm の解決・lint・format・テスト・タスク実行      |
| パッケージ管理 | pnpm v11（`vp` 経由で実行）                                              |
| バックエンド   | Hono on Node.js（`@hono/node-server`）                                   |
| フロントエンド | React + Vite + Tailwind v4 + shadcn/ui（Base UI）                        |
| フロント設計   | Feature-Sliced Design (FSD v2.1) + steiger による検査                    |
| データ層       | Hono RPC クライアント + TanStack Query（エンドツーエンドで型付け）       |
| DB             | drizzle ORM（本番は Aurora DSQL、ローカルは Postgres）                   |
| 認証           | RFC 10017 の BFF パターン（本番は Cognito、ローカルは oidc-server-mock） |
| インフラ       | AWS CDK (TypeScript)                                                     |
| Lint/format    | oxlint + oxfmt + 型チェック（`vp check`）                                |
| テスト         | Vitest（`vp test`。backend は PGlite 上で実行）                          |
| Hooks / CI     | `vp hooks` + `vp staged` · GitHub Actions（`setup-vp`）                  |

## 構成

```
apps/
  backend/   Hono の API — /auth（OAuth 遷移）と /me・/tasks（JSON API）を提供し、AppType を公開
  frontend/  React SPA（FSD）— TanStack Query + Hono RPC でバックエンドを型付きで呼ぶ
  e2e/       Playwright の E2E — 本物の backend に対して画面を操作し、スクリーンショットも比べる
  iac/       AWS CDK — フロント配信・API・Cognito・DB・セッションテーブル
packages/
  db/              @icasu/db — drizzle のスキーマ / DB クライアント / マイグレーション
  backend-auth/    @icasu/backend-auth — 認証（RFC 10017 の BFF パターン）の Hono app
  logger/          @icasu/logger — 構造化ログと監査ログ（pino のラッパ）
  object-storage/  @icasu/object-storage — S3 アクセス（presign・存在確認・削除）
  simple-result/   @icasu/simple-result — 失敗を throw せず値で返す最小の Result<T, E>
```

依存の向きは `apps/*` → `packages/*` の一方向のみ。

## はじめ方

### 前提

- **Docker**（必須）— ローカルの DB・セッションストア・OIDC プロバイダを docker-compose の
  エミュレータで動かす。AWS 認証情報は不要。
- **[Vite+](https://viteplus.dev)（`vp`）**（必須・グローバルインストール）— Node.js は
  `.node-version`、pnpm は `package.json` の `packageManager` から `vp` が解決・取得する（個別の
  インストールは不要）。

### セットアップ

```bash
vp install                                         # Node / pnpm の取得 + 依存インストール + Git フック設定

cp .env.example .env                               # ローカル開発の設定（全パッケージ共通の 1 ファイル）

vp run local:up                                    # Postgres + DynamoDB Local + OIDC mock + Garage
vp run db:migrate                                  # ローカル Postgres にスキーマを適用
vp run db:seed                                     # （任意）動作確認用の member/admin + タスク 101 件
vp run dev                                         # backend (:3001) + frontend (:5001)
```

`.env` はリポジトリルートの 1 ファイルだけで、docker-compose・backend・db スクリプト・drizzle-kit・Vite が
共通で読む（gitignore 済み。パッケージごとの `.env` は置かない）。

ポートが他のプロジェクトや worktree と衝突する場合は、`.env` だけを書き換えれば変えられる。ポートの
変数（`DB_PORT`・`PORT`・`DEV_PORT`・`DYNAMODB_PORT`・`OIDC_PORT`・`S3_PORT`）を変え、同じファイルの
接続先 URL のポートも合わせる（どの URL を合わせるかは `.env.example` の各変数のコメント）。
docker-compose を作り直す（`vp run local:up`）と、コンテナのポートと OIDC mock のリダイレクト URI が追随する。
Vite はポートが使用中なら別ポートに逃げずに起動を失敗させる。

**git worktree で並列に作業するときは、`cp` の代わりに `vp run local:env` で `.env` を作る。** 他の worktree の
`.env` と使用中のポートを避けたポートの組を選び、接続先 URL と Cookie 名も合わせて書く（既存の `.env` は
上書きしない）。docker-compose のプロジェクト名（`COMPOSE_PROJECT_NAME`）も worktree の絶対パスから決めて書くので、
ディレクトリ名が同じでも、コンテナと DB は worktree ごとに別になる
（[ADR 0015](docs/adr/0015-worktree-local-env-and-e2e-db-reset.md)）。

#### 既存の `.env` の移行

`COMPOSE_PROJECT_NAME` の無い `.env` はそのまま使えるが、プロジェクト名はディレクトリ名のままになる。同じ名前の
ディレクトリに別の worktree や clone があると DB を共有し、片方の `vp run e2e` がもう片方の DB を消す。
当てはまるなら、片方の `.env` を次の順で作り直す。**作り直した側の DB とファイルの中身は引き継がれず、空から始まる。**

1. 作り直す側で `docker compose --profile e2e down` を流す（共有しているので、相手側のコンテナも止まる）。
2. **相手側で `vp run local:up` を流し、起動したままにする。** 別の clone の `.env` は `local:env` から見えず、
   止まっていると同じポートを選んで、また DB を取り違えることがある。
3. 作り直す側で `.env` を消し（手で変えた値は控えておく）、`vp run local:env` → `vp run local:up` →
   `vp run db:migrate` を流す。

1 を忘れると、古いコンテナがポートをふさぎ続ける。`docker compose -p <古いプロジェクト名> --profile e2e down` で止めて、
2 からやり直す（古い名前は `docker compose ls` で確かめる）。古いボリュームは、相手側が使っているので消さない。

`.env` を用意せずに `vp run dev` すると、バックエンドは起動時の設定検証（`loadAuthConfigFromEnv`）で
即座に落ちる。`vp run db:migrate` は初回とスキーマ変更時のみ必要。`vp run db:seed` は任意で、何度流しても
同じ状態に収束する（tasks は入れ直し、users は upsert）。

### ログイン

http://localhost:5001 を開くと OIDC のログイン画面へリダイレクトされる。
oidc-server-mock に事前定義したユーザーでログインするとタスク一覧に戻る:

| ユーザー | パスワード | `sub`         |
| -------- | ---------- | ------------- |
| `member` | `member`   | `member-user` |
| `admin`  | `admin`    | `admin-user`  |

role は DB 側の責務で、どちらのユーザーも初回アクセス時に JIT で `role='member'` の行が作られる。
`vp run db:seed` を流していれば admin 行は最初から `role='admin'` で入っている。seed を使わない場合は
`update users set role='admin' where user_sub='admin-user';` で昇格する。
2 人目以降は admin が `/users` の画面からロールを変えられる
（認可の設計は [`apps/backend/CLAUDE.md`](apps/backend/CLAUDE.md)「認証・認可」節）。

## ローカル構成

`vp run local:up` + `vp run dev` で立ち上がるローカル開発時の構成。DB・セッションストア・
OIDC プロバイダは docker-compose のエミュレータで代替するため、AWS 認証情報は不要。

```mermaid
architecture-beta
    service pg(logos:postgresql)[Postgres 5432]
    service ddb(logos:aws-dynamodb)[DynamoDB Local 8000]
    service s3(logos:aws-s3)[Garage 3900]
    junction jct1
    service api(logos:hono)[Hono API 3001]
    service vite(logos:vite)[Vite Dev Server 5001]
    service oidc(server)[oidc server mock 8080]
    junction jct2
    service browser(internet)[Browser]

    browser:L -- R:jct2
    jct2:T --> B:oidc
    browser:T --> B:vite
    browser:B --> T:s3
    vite:T --> B:api
    api:T -- B:jct1
    jct1:L --> R:ddb
    jct1:R --> L:pg
    api:R --> L:s3
```

| リソース                   | 説明                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser                    | ユーザーのブラウザ。SPA を表示し、OAuth のログイン/ログアウトは oidc-server-mock へ直接遷移する。ファイルのアップロード/ダウンロードは presigned URL で Garage と直接やり取りする（API を経由しない）。                                   |
| Vite Dev Server (`:5001`)  | フロントの開発サーバ。SPA を配信し、`/api/*`・`/auth/*` を Hono API へプロキシする。                                                                                                                                                      |
| Hono API (`:3001`)         | Hono バックエンド。JSON API（`/me`・`/tasks`・`/files`）と OAuth 遷移（`/auth`）を処理し、セッションを検証。                                                                                                                              |
| Postgres (`:5432`)         | アプリデータ（tasks・file_nodes など）の DB（drizzle 経由）。docker-compose のエミュレータ。本番は Aurora DSQL。                                                                                                                          |
| DynamoDB Local (`:8000`)   | 不透明セッション + 一時 state のストア。docker-compose のエミュレータ。本番は DynamoDB。                                                                                                                                                  |
| oidc-server-mock (`:8080`) | ローカル用の OIDC プロバイダ。docker-compose のエミュレータ。本番は Cognito。                                                                                                                                                             |
| Garage (`:3900`)           | S3 互換のオブジェクトストレージ（ファイル管理機能の実体）。presigned URL の署名検証が実際に動く必要があるためモックではなくこれで代替する。docker-compose のエミュレータ。本番は S3（[ADR 0006](docs/adr/0006-garage-for-local-s3.md)）。 |

## クラウド構成（AWS）

`vp run cdk:deploy`（AWS CDK / `apps/iac`）でデプロイする本番相当の構成。ローカルの
エミュレータは、CloudFront + S3（SPA 配信）、Lambda Web Functions（Hono API）、
Aurora DSQL（アプリ DB）、DynamoDB（セッション）、Cognito（OIDC）に置き換わる。

```mermaid
architecture-beta
    group aws(logos:aws)[AWS]
    service dsql(logos:aws-aurora)[Aurora DSQL] in aws
    service ddb(logos:aws-dynamodb)[DynamoDB Sessions] in aws
    junction jct1 in aws
    service lambda(logos:aws-lambda)[Lambda Web Function Hono API] in aws
    service s3(logos:aws-s3)[S3 SPA assets] in aws
    service cf(logos:aws-cloudfront)[CloudFront] in aws
    service cognito(logos:aws-cognito)[Cognito Hosted UI] in aws
    junction jct2
    service browser(internet)[Browser]

    browser:L -- R:jct2
    jct2:T --> B:cognito
    browser:T --> B:cf
    cf:R --> L:s3
    cf:T --> B:lambda
    lambda:T -- B:jct1
    jct1:L --> R:ddb
    jct1:R --> L:dsql
```

CloudFront が全リクエスト（SPA・`/api`・`/auth`）の単一エントリになる。API のエンドポイントは
CloudFront の OAC で署名されたリクエストしか受け付けず、利用者の認証は API 内のセッション
ミドルウェアが担う。`STAGE`（`dev` / `prod`）
以外の設定は `apps/iac/src/config.ts` に定数で持つ。

スタック構成・各リソースの詳細・デプロイ手順・DSQL のアプリ側 follow-up は
[`apps/iac/README.md`](apps/iac/README.md) を参照。

## スクリプト（リポジトリルートから実行）

| コマンド                      | 説明                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| `vp run dev`                  | 両アプリを起動                                                                              |
| `vp run dev:backend`          | バックエンドのみ                                                                            |
| `vp run dev:frontend`         | フロントエンドのみ                                                                          |
| `vp run build`                | フロントエンドをビルド                                                                      |
| `vp run test`                 | 全テストを実行（Docker 不要 — backend は PGlite で実行）                                    |
| `vp check`                    | format + lint + 型チェック（CI で使用）                                                     |
| `vp check --fix`              | format + lint の自動修正                                                                    |
| `vp run steiger`              | フロントの FSD アーキテクチャ検査                                                           |
| `vp run e2e`                  | E2E とスクリーンショット比較（Playwright）。先に `local:up` が要る。DB を作り直してから流す |
| `vp run e2e:update-snapshots` | 見た目を意図して変えたときに、スクリーンショットの基準画像を撮り直す                        |
| `vp run local:env`            | この worktree 用の `.env` を空いているポートで作る                                          |
| `vp run local:up`             | ローカル基盤を起動し、使える状態になるまで待つ（DB + DynamoDB + OIDC mock + Garage）        |
| `vp run db:up`                | `local:up` と同じ基盤を起動する（使える状態になるのを待たない）                             |
| `vp run db:down`              | ローカル基盤の停止                                                                          |
| `vp run db:generate`          | スキーマ変更から drizzle マイグレーションを生成                                             |
| `vp run db:migrate`           | マイグレーションをローカル Postgres に適用                                                  |
| `vp run db:seed`              | 動作確認用データを投入（member/admin + タスク 101 件）                                      |
| `vp run db:reset`             | ローカル DB をスキーマごと作り直してマイグレーションを当て直す                              |
| `vp run db:push`              | スキーマを直接反映（マイグレーション無し。開発用）                                          |
| `vp run db:studio`            | drizzle studio を起動                                                                       |
| `vp run cdk:synth`            | CDK スタックを synth                                                                        |
| `vp run cdk:diff`             | CDK スタックの差分を表示                                                                    |
| `vp run cdk:deploy`           | CDK スタックをデプロイ                                                                      |

`vp test` / `vp dev` / `vp build` は組み込みコマンドで、カレントパッケージに対して直接走る（ルートの
script を呼ぶなら `vp run`）。

## 開発の作法

### コミット前に通すもの

pre-commit フック（`.vite-hooks/pre-commit`）で `vp staged`（ステージしたファイルへの `vp check --fix`）と
steiger が走る。フックは `vp install` 時に `prepare`（`vp config`）が有効化する。`core.hooksPath` が既に
別の場所を指しているクローンでは有効化がスキップされるので、`git config --unset core.hooksPath` してから
`vp config` を実行する。`git commit --no-verify` は使用禁止。

### 依存の追加・更新

registry は Takumi Guard プロキシ（npm.flatt.tech）、`pnpm-workspace.yaml` には
`minimumReleaseAge`（21 日）を設定している。
回避には`minimumReleaseAgeExclude` を使うが、これは期日コメント付きの一時的な措置とする。

依存の追加・更新は `vp add` / `vp update`（pnpm に委譲される）で行う。Vite・Vitest・oxlint・oxfmt は
`vite-plus` に同梱されるので個別に入れず、`pnpm-workspace.yaml` の `catalog` で `vite-plus`（と `vite`
エイリアス）のバージョンを揃えて上げる。

`pnpm-lock.yaml` を変更したらコミット前に cold cache で検証すること（pnpm は supply-chain policy の
検査結果をキャッシュするため、手元の `vp install` が通っても CI で落ちることがある）。lockfile の
`resolution` に `tarball: https://registry.npmjs.org/...` が直書きされているとプロキシを迂回するため
ポリシーで拒否される。その場合は `tarball:` フィールドだけを削除する（`integrity` は残るので検証は弱まらない）。

cold cache での検証は、マニフェスト（`package.json` 群・`pnpm-lock.yaml`・`pnpm-workspace.yaml`・`.npmrc`）を
空のディレクトリにコピーし、そこで次を実行する。

```bash
CI=true vp install --frozen-lockfile --ignore-scripts -- --store-dir "$PWD/.store" --cache-dir "$PWD/.cache"
```

#### 脆弱性対応で `minimumReleaseAge` を緩める基準

`minimumReleaseAge` は未知のリスク（乗っ取られたアカウントや改ざんされたリリース）を、待つことで防いでいる。
既知の脆弱性を直すためにこれを緩めるのは、待つ間に実際に突かれる見込みが高いときだけにする。既定は「修正版が
21 日を満たすまで待つ」で、次を**すべて**満たすときに限り `minimumReleaseAgeExclude` に足す。

1. 脆弱なコードに、本番のランタイムで到達する経路がある（dev 専用ツールや CLI の中の依存は待つ）
2. ネットワーク越し、または信頼できない入力から突ける
3. 深刻度が high 以上、または悪用が報告されている

足すときは次を守る。

- `パッケージ@版` で版を完全に固定する（範囲指定にしない）
- 公開直後の版は避け、公開者と差分の大きさが修正内容に見合っているかを確かめる
- その版の依存も 21 日未満ならブロックされるので、必要なものは一緒に足す
- コメントに advisory の URL と期日（公開日 + 21 日）を書き、期日を過ぎたら消す

範囲を破る `overrides` も同じく最後の手段とし、親を指定して（`親>子`）効く範囲を絞る。audit の件数を 0 に
すること自体は目的にしない。

### GitHub リポジトリの設定

このテンプレートからリポジトリを作ったら、オーナーが次を 1 回だけ行う。

#### `pull_request_target` を許可する（公開リポジトリだけ）

GitHub は公開リポジトリで `pull_request_target` を既定で止める。許可しないと、受け入れテストの承認
（`acceptance-approval.yml`）と AI レビュー（`ai-review.yml`）が `startup_failure` になる。

```bash
echo '{"name":"allow-acceptance-approval","enforcement":"active","conditions":{"workflow_path":{"include":[".github/workflows/acceptance-approval.yml"],"exclude":[]}},"rules":[{"type":"restrict_action_events","parameters":{"allowed_events":["pull_request_target","issue_comment"]}}]}' |
  gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" "repos/{owner}/{repo}/actions/policies" --input -

echo '{"name":"allow-ai-review","enforcement":"active","conditions":{"workflow_path":{"include":[".github/workflows/ai-review.yml"],"exclude":[]}},"rules":[{"type":"restrict_action_events","parameters":{"allowed_events":["pull_request_target","issue_comment","workflow_dispatch"]}}]}' |
  gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" "repos/{owner}/{repo}/actions/policies" --input -
```

対象をそれぞれのワークフローだけに絞ること。絞らずに作ると、許可した以外のイベントで動く CI などが止まる。設定した内容は
リポジトリの Settings → Actions → Policies で確かめられる。

#### AI レビューのトークンを登録する

Claude のトークンは、main の run だけが使える environment `claude` に置く。リポジトリの secret に置くと、ブランチに足した
ワークフローから読める（[ADR 0025](docs/adr/0025-ai-review-on-pull-request-target.md)）。

```bash
# 1. environment を作り、使えるブランチを main だけにする
echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
  gh api -X PUT "repos/{owner}/{repo}/environments/claude" --input -
gh api -X POST "repos/{owner}/{repo}/environments/claude/deployment-branch-policies" -f name=main -f type=branch

# 2. トークンを作り、environment に登録する（値は入力を求められたときに貼る）
claude setup-token
gh secret set CLAUDE_CODE_OAUTH_TOKEN --env claude
```

environment は、ワークフローが動く前に作る。無いまま動くと、ブランチの制限が無いものを GitHub が自動で作る。

トークンをリポジトリの secret に置いているリポジトリを移すときは、次の順に行う。この順なら、途中でもレビューは止まらない。

1. 上のポリシー `allow-ai-review` を、`allowed_events` に `"pull_request"` を足して作る。足さないと、3 が済むまで今の
   ワークフローが止まる。
2. 上の手順で environment を作り、トークンを登録する。
3. `ai-review.yml` を `pull_request_target` で動かす変更を main に入れる。
4. 新しく開いた PR に、AI レビューの判定が付くことを確かめる。
5. リポジトリの secret を消す: `gh secret delete CLAUDE_CODE_OAUTH_TOKEN`
6. Settings → Actions → Policies で、`allow-ai-review` から `pull_request` を外す。

#### 自動マージを有効にする

検査と AI の判定がそろった PR の自動マージ（`auto-merge.yml`）は、既定では判定を run の summary に出すだけで、マージは
しない。有効にするには、Settings → Secrets and variables → Actions の Variables タブで、リポジトリ変数 `AUTO_MERGE` を
`true` にする。止めるときは変数を消す。

ブラウザで設定するのは、エージェントが使う `gh` のトークンに変数を書き込む権限を与えないため（与えると、エージェントが
自動マージを自分で有効にできてしまう）。

## 型安全な API 呼び出し

フロントエンドはこれを Hono RPC クライアントを用いて型安全にAPIを呼び出せる。

## ドキュメント

設計判断と背景は各パッケージの `CLAUDE.md` に集約している。

| ドキュメント                                                         | 内容                                                               |
| -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`CLAUDE.md`](CLAUDE.md)                                             | モノレポ全体の規約（構成・コメント方針・コミット/ツール導入）      |
| [`apps/backend/CLAUDE.md`](apps/backend/CLAUDE.md)                   | 合成点・公開面（`AppType` 一本）・入力検証・認証/認可              |
| [`apps/frontend/CLAUDE.md`](apps/frontend/CLAUDE.md)                 | Feature-Sliced Design (FSD v2.1)・ルーティング・shadcn の追加      |
| [`apps/iac/CLAUDE.md`](apps/iac/CLAUDE.md)                           | CDK の規約（`STAGE` のみ・context 不使用・`CfnOutput` 不使用）     |
| [`packages/db/CLAUDE.md`](packages/db/CLAUDE.md)                     | DSQL 互換のスキーマルール・自前マイグレーションランナー            |
| [`packages/backend-auth/CLAUDE.md`](packages/backend-auth/CLAUDE.md) | 認証（RFC 10017 の BFF パターン）の設計・公開 API・テスト方針      |
| [`docs/specs/authentication.md`](docs/specs/authentication.md)       | 認証のシーケンス図（ログイン・ログアウト・リフレッシュ・API 保護） |
| [`docs/guides/auto-merge.html`](docs/guides/auto-merge.html)         | PR の検査と自動マージの運用ガイド（ブラウザで開いて読む）          |
