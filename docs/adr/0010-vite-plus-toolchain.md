# ADR 0010 — 開発ツールチェーンを Vite+（`vp`）に集約する

- ステータス: **採用**（2026-11-04）

## 背景

これまでは目的ごとに別々のツールを組み合わせていた。Node / pnpm のバージョン固定は mise、lint / format は
oxlint + oxfmt（設定は `.oxlintrc.json` / `.oxfmtrc.json`）、型チェックは各パッケージの `tsc --noEmit`、テストは
Vitest（パッケージごとの `vitest.config.ts`）、Git フックは husky + lint-staged、パッケージ横断の実行は
`pnpm -r` / `pnpm --filter`、CI は `pnpm/action-setup` + `actions/setup-node` を使っていた。

ツールごとに設定ファイル・バージョン・CI のセットアップが分かれるため、更新のたびに組み合わせの整合を
人が保つ必要があった。oxlint / oxfmt / Vitest / Vite はいずれも VoidZero 系のツールで、
[Vite+](https://viteplus.dev) がこれらを 1 つの CLI（`vp`）と 1 つの設定ファイル（`vite.config.ts`）に
まとめている。

## 決定

**ツールチェーンを Vite+ に集約し、`vp` はグローバルインストールを前提にする。**

- lint / format / staged の設定はルートの `vite.config.ts` だけに置く。テスト設定は各パッケージの
  `vite.config.ts` の `test` に置き、テストコードは `vite-plus/test` から import する。
- 型チェックは `tsc --noEmit` をやめ、`vp check` の型チェック（`lint.options.typeAware` + `typeCheck`。
  tsgolint が各パッケージの `tsconfig.json` で検査する）に一本化する。
- Node は `.node-version`、pnpm は `package.json` の `packageManager` から `vp` が解決する。mise は使わない。
- Git フックは `vp hooks`（`.vite-hooks/`）+ `vp staged`、CI は `voidzero-dev/setup-vp` を使う。
- Vite・Vitest・oxlint・oxfmt は `vite-plus` の同梱版を使う。`pnpm-workspace.yaml` の `catalog` で
  `vite-plus` と `vite`（同梱コアへのエイリアス）のバージョンを固定する。

## 検討した代案

- **個別ツールの組み合わせを維持する（不採用）** —— 動いてはいたが、設定・バージョン・CI の手順が
  ツールの数だけ分かれたままになる。Vite+ の同梱版はバージョンを揃えて検証されており、組み合わせの整合を
  自前で保つ必要がなくなる。
- **Vite+ を導入しつつ、型チェックだけ `tsc --noEmit` に残す（不採用）** —— TypeScript 7 のネイティブ実装
  （tsgo）を使う点は tsgolint と同じで、検出能力の差はない（全パッケージで型エラーを検出できることを
  確認済み）。`tsc` を残すと、型チェックだけ各パッケージで別に回すことになり、集約した意味が薄れる。
- **Node / pnpm の管理を mise に残す（不採用）** —— `vp` も同じファイル（`.node-version` / `packageManager`）を
  読むため、両方を使うと管理者が二重になる。CI の `setup-vp` も `vp` の解決順に従うので、ローカルと CI の
  解決経路を揃えられる。

## 結果

- **`vp` がグローバルに無いと何も動かない。** README の前提に「必須」と明記した。
- **`minimumReleaseAge`（21 日）がツールチェーン本体にも掛かる。** `vite-plus` は Vite・Vitest・oxlint・oxfmt を
  固定バージョンで同梱するので、どれかを上げるには `vite-plus` ごと上げる。ローカルの `vite-plus` は
  グローバルの `vp` より古いことがある（採用時点ではローカルが 1.2.0、グローバルが 1.4.0）。
- **組み込みコマンドと script の名前が重なる。** `vp test` / `vp dev` / `vp build` / `vp check` は組み込みで、
  package.json の script を呼ぶときは `vp run <script>` にする必要がある。ルートに組み込みと同名の script を
  置かない。
- **型情報を使う lint ルールが新たに有効になる。** 型チェックのために typeAware を有効にした結果、型情報を使う
  lint ルールも有効になった。採用時に検出されたものはコードを直すか、理由を添えて設定で無効化した。
- **既存のクローンは `core.hooksPath` の付け替えが要る。** husky が設定した `core.hooksPath` が残っていると、
  `vp config` はフックの有効化をスキップする。

## 見直す条件

Vite+ の同梱ツール（特に tsgolint の型チェック）が TypeScript の新しい版に追随しなくなったとき、または
Vite+ の開発・配布が止まったときに再検討する。型チェックだけが問題なら、まず `vp exec tsc --noEmit` への
部分的な戻しを検討する。
