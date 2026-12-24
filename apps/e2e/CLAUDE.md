# CLAUDE.md — apps/e2e

Playwright の E2E。その worktree のローカル環境（docker-compose の基盤 + API + Vite）に対して流す
（根拠は [ADR 0015](../../docs/adr/0015-worktree-local-env-and-e2e-db-reset.md)）。

## 前提と流し方

- 新しい worktree では `vp run local:env`（`.env` を作る）→ `vp run local:up` → `vp run e2e`。
  API と Vite が動いていなければ Playwright が起動する。
- ブラウザは docker-compose の `playwright` サービス（profile `e2e`）の中で動く。`vp run e2e` が起動する。
  ホストに Playwright のブラウザを入れても使わない（スクリーンショットが環境で変わるため）。
- seed の日時は `global-setup.ts` が固定する。ブラウザのロケールとタイムゾーンは `playwright.config.ts` で固定している。
- **実行の最初に `db:reset` と `db:seed` を流す**（`global-setup.ts`）。その worktree の DB は seed の状態に戻る。
- ログイン状態は `tests/auth.setup.ts` が role ごとに作る。テストは `test.use({ storageState: storageStatePath(role) })`
  で使う。

## テストの書き方

- ロケーターは `getByRole` / `getByLabel` を使う。CSS セレクタや `data-testid` は、名前で引けない要素だけにする。
- 前提にしてよいデータは seed が入れるもの（`packages/db/src/seed.ts`）と、そのテスト自身が作ったものだけ。
  他のテストが作ったデータに依存しない。
- テストは 1 worker で順に流れる（DB を作り直すのは実行の最初の 1 回だけのため）。並列化するなら DB の分け方から
  考え直す。
- 見た目は `tests/visual.spec.ts` が基準画像（`tests/__screenshots__/`）と比べる。画面を足すときはここに足す。
- **基準画像は、見た目を意図して変えたときだけ `vp run e2e:update-snapshots` で更新する。** E2E が落ちたからと
  いって基準画像を更新して通さない。更新したら PR テンプレートの「見た目の変更」に、どの画像をなぜ変えたかを書く
  （変更前後は PR の「Files changed」で画像として比べられる）。
- package の script 名に `test` を使わない（ルートの `vp run test` は全パッケージの `test` を呼ぶので、Docker の要る
  E2E が単体テストに混ざる）。
