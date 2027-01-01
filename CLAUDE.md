# CLAUDE.md

このリポジトリで作業する際のガイダンス。

## 概要

pnpm workspaces のモノレポ。Hono RPC + TanStack Query でエンドツーエンド型安全。ツールチェーン
（Node / pnpm の解決・lint・format・型チェック・テスト・タスク実行・Git フック）は Vite+（`vp`、
グローバルインストール前提）に集約し、設定はルートの `vite.config.ts` に置く（根拠は
[ADR 0010](docs/adr/0010-vite-plus-toolchain.md)）。

セットアップ・ローカル起動・ログイン手順は [`README.md`](README.md)（「はじめ方」）。**ここには
書かない**。

## モノレポ構成

`pnpm-workspace.yaml` の対象は `apps/*` と `packages/*`。デプロイ単位（実行可能なアプリ）を `apps/`、
それらから `workspace:*` で参照される内部ライブラリを `packages/` に置く。**依存は `apps/*` →
`packages/*` の一方向のみ**（`packages` から `apps` は参照しない）。

内部パッケージは `@icasu/*` で名前空間を切り、**ビルド無しの TS ソースを `exports` で直接公開する**
（`tsconfig.base.json` の `allowImportingTsExtensions` 前提）。

パッケージ固有の規約は**そのパッケージの `CLAUDE.md` に書く**（ルートに持ち込まない）。新しい
パッケージに `CLAUDE.md` を足したらこの表にも追記する。

| パッケージ              | 役割と、そのパッケージ固有の規約                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/backend`          | Hono の API（Node / Lambda）。合成点・`AppType` 一本の公開面・入力検証・認可 → [`CLAUDE.md`](apps/backend/CLAUDE.md)                                                          |
| `apps/frontend`         | React SPA。Feature-Sliced Design (FSD v2.1)。backend の `AppType` を Hono RPC で型として取り込む → [`CLAUDE.md`](apps/frontend/CLAUDE.md)                                     |
| `apps/e2e`              | Playwright の E2E。本物の backend に対して流し、実行の最初に DB を作り直す → [`CLAUDE.md`](apps/e2e/CLAUDE.md)                                                                |
| `apps/iac`              | AWS CDK。設定は環境変数 `STAGE` のみ・CDK context 不使用・`CfnOutput` 不使用 → [`CLAUDE.md`](apps/iac/CLAUDE.md)                                                              |
| `@icasu/db`             | Drizzle のスキーマ / DB クライアント。スキーマルール（DSQL 互換。`pgEnum`/FK/連番 PK は使わない）・マイグレーション適用フロー → [`CLAUDE.md`](packages/db/CLAUDE.md)          |
| `@icasu/backend-auth`   | 認証（RFC 10017 の BFF パターン。OIDC 認可コード + PKCE）の Hono app。`createAuth(config)` / `loadAuthConfigFromEnv` を公開 → [`CLAUDE.md`](packages/backend-auth/CLAUDE.md)  |
| `@icasu/logger`         | 構造化ログと監査ログ（pino のラッパ） → [`CLAUDE.md`](packages/logger/CLAUDE.md)                                                                                              |
| `@icasu/object-storage` | S3 アクセス（presign・`headObject`・`deleteObjects`）を閉じ込める。`@icasu/db/client` と同じく静的 import・env 直読み可 → [ADR 0005](docs/adr/0005-object-storage-package.md) |
| `@icasu/simple-result`  | 失敗を throw せず値で返すための最小 `Result<T, E>`（`ok` / `err`）                                                                                                            |

## 変更したら通すもの（リポジトリルートから）

コミット前に通す。どれもルートから全パッケージが対象になる（パッケージに `cd` して個別に回す必要はない）。

| 目的                       | コマンド                                                         |
| -------------------------- | ---------------------------------------------------------------- |
| format + lint + 型チェック | `vp check`（自動修正は `vp check --fix`）                        |
| テスト（全パッケージ）     | `vp run test`                                                    |
| FSD アーキテクチャ検査     | `vp run steiger`（frontend を触ったとき）                        |
| E2E                        | `vp run e2e`（アプリの挙動を変えたとき。先に `vp run local:up`） |

`vp test` / `vp dev` / `vp build` は**組み込みコマンド**で、package.json の script ではなくカレント
パッケージに対して直接走る。ルートの script（全パッケージへの委譲）は `vp run <script>` で呼ぶ。
型チェックは `tsc` ではなく `vp check`（tsgolint が各パッケージの `tsconfig.json` で検査する）。

その他のスクリプト（`dev` / `db:*` / `cdk:*` / `local:up`）は [`README.md`](README.md)「スクリプト」。

## テストの置き場所（変更に応じて足す）

| 変更                                     | 足すテスト                                                       |
| ---------------------------------------- | ---------------------------------------------------------------- |
| API のルート・ドメインのロジック         | backend のルート単体テスト（`backend-testing` skill）            |
| 画面・部品の表示の分岐と、操作で呼ぶ API | frontend の Vitest + RTL（`frontend-testing` skill）             |
| ユーザーの操作の流れ・権限による到達性   | E2E（[`apps/e2e/CLAUDE.md`](apps/e2e/CLAUDE.md)）                |
| 画面を足した・見た目を意図して変えた     | `apps/e2e/tests/visual.spec.ts` に画面を足す／基準画像を撮り直す |

`playwright-cli` / `playwright-trace` skill を使う前に、[`apps/e2e/CLAUDE.md`](apps/e2e/CLAUDE.md)「公式 skill」の節を
読む（公式の手順のままだと、グローバルインストールなど、このリポジトリの決まりと違うことをする）。

## 設計監査

設計監査は `design-auditor` が担当する（設計が固まった時点か、PR を ready にする前）。
実装済みならコミットしてから頼み、対象の commit を渡す。監査は作業ツリーを読むので、終わるまで変更しない。
監査は read-only なので、指摘の反映は依頼した側が行う。通常のコードレビューやスタイルの指摘には使わない。

## ドキュメントの言語

**コメント・ドキュメントは日本語で書く**（コード内コメント、`CLAUDE.md` / `README` などの Markdown、
`.env.example` の説明、コミットメッセージ等）。コード上の識別子や技術用語・コマンドは原語のままでよい。

## コードコメントの方針

- コメントには **why（なぜそうするのか）と非自明な前提**を書く。**what / how は書かない**（コードを
  読めば分かる）。
- 具体的には、選択の理由・トレードオフ、外部仕様や制約（RFC・プロバイダの挙動・ブラウザ仕様）、一見
  不要／不自然に見えるコードが必要な事情、ハマりどころを残す。
- コメントが what の言い換えになっているなら、**コメントではなくコードを直す**（名前と構造で意図を
  伝える）。
- **設計判断・アーキテクチャの根拠はコードに書かない**。`CLAUDE.md` / `docs/specs/` / `docs/adr/` に集約し、
  コードには局所の why だけ残す（両方に書くと drift する）。
- **コードから `docs/plans/` を参照しない**（plan は実装前の一時文書で、節番号ごと動く）。参照先は
  `docs/specs/` / `docs/adr/` にし、対応する記述が無ければコメント側を自足させる。
- **経緯を書かない**（「かつて〜だった」「〜を撤去したため」）。現在のコードの状態と理由だけを書く。
- **依存方向に逆らう知識を書かない**。下位レイヤ（`entities` などドメイン）のコメントに、上位（wire /
  routes / repo / DB）がそれをどう使うかの知識を持たせない（例: enum の値配列に「wire も DB もここから
  派生させる」と書かない——それは派生させる側の関心）。

## コードの並び順（stepdown）

ファイル内の関数・定義は**上から下へ抽象度が下がる**ように並べる。**呼ぶ側を呼ばれる側より上に置く**
（公開エントリ／オーケストレーション関数が先、そこから呼ばれるヘルパが後）。意図だけ掴みたい人が
ファイル上部だけ読めば済むようにするため。「定義を使う前に書く」ためだけの機械的な bottom-up 順にしない。

## ドキュメントの置き場所

`CLAUDE.md` は毎セッション全文がコンテキストに載る。何でもここに足すと肥大化して**指示が効かなくなる**
ので、1 ファイル **200 行未満**を守る。

| 内容                                                           | 置き場所                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------- |
| プロジェクト全体の恒久ルール（構成・共通コマンド・コミット等） | ルート `CLAUDE.md`                                              |
| 特定パッケージにしか効かないルール                             | そのパッケージ直下の `CLAUDE.md`（上表）                        |
| 特定のファイル型・パスでだけ効かせたいルール                   | `.claude/rules/*.md`（`paths:` frontmatter でスコープ）         |
| 手順的で、必要なときだけ読めばよいもの                         | `.claude/skills/<name>/`（常時ロードしない）                    |
| 仕様の全体像（**今どうなっているか**・長文）                   | `docs/specs/*.md`（`CLAUDE.md` からリンクし、両方に書かない）   |
| 設計判断の根拠（**なぜそう決めたか**・代案と棄却理由）         | `docs/adr/*.md`（決定時点のスナップショット。後から更新しない） |
| これから作るものの手順と受け入れ条件                           | `docs/plans/*.md`（根拠は再説せず ADR へリンクする）            |
| セットアップ・起動手順など人間向けの導入                       | `README.md`                                                     |
| **破られたら困ること**                                         | hook / `.claude/settings.json` の `permissions.deny`            |

`docs/specs/*.md` に書くのは**複数のファイル／パッケージに跨る約束だけ**。1 ファイルに閉じる理由は
コードコメントに書き、spec には書かない（**同じことを両方に書かない**。判断の目安は「そのファイルだけ
読む人が知る必要があるか、他のファイルを読む人が知る必要があるか」）。spec は機能横断のテーマで切り、
**特定機能に依存する記述はその機能の spec かコードコメントへ出す**（例: 楽観ロックの一般則は
`optimistic-lock.md`、`file_nodes` 固有の版増分は repo のコメント）。

**`CLAUDE.md` / `.claude/rules/` / auto memory を書く・直す・削るときは、先に `claude-md-memory` skill
（[`.claude/skills/claude-md-memory/`](.claude/skills/claude-md-memory/)）を読む。**

現行の `.claude/rules/`: [`result-type.md`](.claude/rules/result-type.md)（失敗は throw せず
`@icasu/simple-result` の `Result` で返す。全 `.ts`/`.tsx` に適用）。

現行の `docs/specs/`: [`backend-architecture.md`](docs/specs/backend-architecture.md)（API のレイヤ設計）・
[`authentication.md`](docs/specs/authentication.md)（認証の全体像）・[`logs.md`](docs/specs/logs.md)
（ログ／監査ログ）・[`optimistic-lock.md`](docs/specs/optimistic-lock.md)（楽観ロック）・
[`file-storage.md`](docs/specs/file-storage.md)（ファイル管理のツリー表現・アップロード・並行制御）。

**覆すのが高くつく決定をしたら ADR を残す。** 起こす基準・書き方・一覧は
[`docs/adr/README.md`](docs/adr/README.md)。

## コミットの方針

`main` への変更はすべて PR 経由で入れる。条件のそろった PR は自動でマージされ、`needs-human` が付いた PR は人が
マージする（根拠は [ADR 0017](docs/adr/0017-auto-merge-first.md)）。

- 作業は `main` から切ったブランチで行う。ブランチ名は `<type>/<内容>`（type はコミットメッセージの
  type と同じ。例: `feat/task-search`）。
- エージェントは PR を作り、マージされるか人に渡るかを見届ける（手順は `open-pr` skill）。**自分ではマージせず**、
  自動マージか人に任せる。人の確認は `/review-pr <番号>`。
- pre-commit / commit-msg フックが落ちたら、**バイパスせず原因を直して再コミットする**。

## ツール導入の方針

パッケージ固有のツール（依存・設定・スクリプト）は、**そのワークスペースパッケージ内に閉じる**
（例: steiger は `apps/frontend`）。ルートには `vp run <pkg>#<script>` への薄い委譲スクリプトのみ置く。
横断的な lint/format/staged の設定は意図的にルートの `vite.config.ts` に集約している（パッケージの
`vite.config.ts` に `lint` / `fmt` を書いても `vp check` は読まない。差分は `overrides` で表す）。

## 依存の追加・更新

依存操作は `vp add` / `vp update` / `vp install`（pnpm に委譲される）で行う。**依存や `pnpm-lock.yaml` を
触るときは [`README.md`](README.md)「依存の追加・更新」を読む。** registry は Takumi Guard プロキシで
`pnpm-workspace.yaml` に `minimumReleaseAge`（21 日）があり、素の pnpm とは挙動が違う。`vite-plus` は
Vite・Vitest・oxlint・oxfmt を同梱するので、これらは個別に足さず `catalog` の `vite-plus` を上げる。

## docker-compose のコンテナ設定ファイル

`docker-compose.yml`（ルート）から volume マウントする設定ファイルは、ルート直下の `docker/<service>/` に
サービス名でディレクトリを分けて置く（例: `docker/oidc-server-mock/users.json`）。アプリの
ソース（`apps/*`）には置かない。
