# CLAUDE.md — apps/e2e

Playwright の E2E。その worktree のローカル環境（docker-compose の基盤 + API + Vite）に対して流す
（根拠は [ADR 0015](../../docs/adr/0015-worktree-local-env-and-e2e-db-reset.md)）。

## 前提と流し方

- 新しい worktree では `vp run local:env`（`.env` を作る）→ `vp run local:up` → `vp run e2e`。
  API と Vite が動いていなければ Playwright が起動する。
- ブラウザは docker-compose の `playwright` サービス（profile `e2e`）の中で動く。`vp run e2e` が起動する。
  テストと基準画像はこのブラウザでだけ撮る（スクリーンショットが環境で変わるため）。
- seed の日時は `global-setup.ts` が固定する。ブラウザのロケールとタイムゾーンは `playwright.config.ts` で固定している。
- **実行の最初に `db:reset` と `db:seed` を流す**（`global-setup.ts`）。その worktree の DB は seed の状態に戻る。
- ログイン状態は `tests/auth.setup.ts` が role ごとに作る。テストは `test.use({ storageState: storageStatePath(role) })`
  で使う。

## テストの書き方

- ロケーターは `getByRole` / `getByLabel` を使う。CSS セレクタや `data-testid` は、名前で引けない要素だけにする。
- 前提にしてよいデータは seed が入れるもの（`packages/db/src/seed.ts`）と、そのテスト自身が作ったものだけ。
  他のテストが作ったデータに依存しない。
- **テストで作ったデータは、作成の途中で落ちても消えるようにする。** 残すと、後に流れる `visual.spec.ts` の画像に写る。
  - 後始末は、作成より先に準備が終わる fixture に書く（例: `tests/tasks.spec.ts` の `titles`）。fixture の準備の中で
    作ると、そこで落ちたときに `use` の後ろが動かない。
  - 全テストの後に seed に無いタスクが残っていると、`global-setup.ts` の検査で実行全体が失敗する。タスク以外は
    検査しない。
- **一覧の中身は `toHaveCount` で件数も確かめる。** 配列を渡した `toContainText` は、余分な項目があっても通る。
- テストは 1 worker で順に流れる（DB を作り直すのは実行の最初の 1 回だけのため）。並列化するなら DB の分け方から
  考え直す。
- 見た目は `tests/visual.spec.ts` が基準画像（`tests/__screenshots__/`）と比べる。画面を足すときはここに足す。
  投稿日時のように実行のたびに変わる値を写す画面は、`page.route` で応答を固定の内容に差し替えて撮る。
- **基準画像は、見た目を意図して変えたときだけ `vp run e2e:update-snapshots` で更新する。** E2E が落ちたからと
  いって基準画像を更新して通さない。更新したら PR テンプレートの「見た目の変更」に、どの画像をなぜ変えたかを書く
  （変更前後は PR の「Files changed」で画像として比べられる）。
- package の script 名に `test` を使わない（ルートの `vp run test` は全パッケージの `test` を呼ぶので、Docker の要る
  E2E が単体テストに混ざる）。

## 受け入れテスト（`tests/acceptance/`）

Issue の受け入れ条件を E2E にしたもの。足す・直す・消すときは `acceptance-tests` skill に従う。既存の
ファイルを変える・消すと、PR に人の承認（`/approve-tests`）が要る。ほかの E2E は `tests/` 直下に置き、`acceptance/` に混ぜない。

## 公式 skill（`playwright-cli` / `playwright-trace`）を使うとき

`.claude/skills/` の 2 つは `playwright-core` 同梱の skill の写しで、書き換えない（版を上げるときは
`node_modules/.pnpm/playwright-core@<版>/node_modules/playwright-core/lib/tools/skills/` から写し直す）。
このリポジトリでは次のとおり読み替える。

- コマンドは `apps/e2e` で `npx --no-install playwright cli …` / `npx --no-install playwright trace …` として呼ぶ。
- **画面を探索して locator を拾う**には `playwright-cli` を使ってよい。ブラウザはホストの Chrome
  （`open --browser chrome`）を使い、`.env` の `DEV_PORT` の URL を開く。ここで撮った画像を基準画像にしない。
- **ログイン状態は `.auth/cli.json` に保存する**（公式の例の `auth.json` は git に無視されず、Cookie を公開しうる。
  `.auth/` の `<role>.json` は E2E が使うので上書きしない）。
  - 保存: `open` → ログイン → アプリの画面が開いたことを確かめる → `state-save .auth/cli.json`。ログインの途中で
    保存すると、アプリの Cookie が入らない。
  - 復元: `open --browser chrome`（URL は付けない）→ `state-load .auth/cli.json` → `goto <URL>`。公式の例と違い、
    `state-load` の後に `open` しない（新しいブラウザになり、読み込んだ Cookie が消える）。
- **ブラウザは `close`、残ったら `close-all` で閉じる。** `kill-all` は使わない（他の worktree のブラウザも止める）。
- **落ちたテストの調べ方**は、`test-results/` の trace（CI では artifact の `playwright-report`）を
  `playwright-trace` で読む。`--debug=cli` での接続は、ブラウザがコンテナにあるため前提にしない。
- 公式の「Planning」「Generate」（`test-generation.md`）のうち、使うのは操作からコードを起こす部分だけにする。
  計画は `specs/` に作らず、Issue の受け入れ条件をもとにする。**条件と実際の動きが違っても、条件やテストを
  動きに合わせない。** まず実装を疑い、条件の誤りはユーザーに聞く（`acceptance-tests` skill の 5 節）。
- 公式の「heal」（落ちたテストを実態に合わせて直す）は、**テストの誤りだと確かめられたときだけ**行う。
  まず実装を疑い、テストを直したら PR の「テスト・基準画像・CI 設定の変更」に理由を書く。
