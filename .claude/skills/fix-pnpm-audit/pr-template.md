# PR 本文のひな形

リポジトリの PR テンプレート（[`.github/pull_request_template.md`](../../../.github/pull_request_template.md)）の見出しを
すべて含む。AI レビューと `/review-pr` がこの見出しを読むので、名前を変えない。

該当がない節も見出しは残し、「なし」と書く。何も無かったことも、レビューする人にとっては情報になる。

```markdown
## 変更点

`vp pm audit` の脆弱性を解消する（実行日: YYYY-MM-DD / 21 日の境目: YYYY-MM-DD）。

- 実行前: critical N / high N / moderate N / low N
- 実行後: critical N / high N / moderate N / low N

### 掃除

| 対象 | 種別 | 結果 | 理由 |
| --- | --- | --- | --- |
| `aws-cdk-lib@2.279.0` | exclude | 削除 | YYYY-MM-DD 公開で 21 日を過ぎた |
| `'<親>><pkg>'` | overrides | 残す | 外すと GHSA-... が再び出る |

### 対応した脆弱性

| advisory | 深刻度 | パッケージ（経路） | 方針 | 版 | 理由 |
| --- | --- | --- | --- | --- | --- |
| [GHSA-...](URL) | high | `cross-spawn`（shadcn > execa） | 範囲内で推移依存を更新 | 7.0.6 → 7.1.2 | shadcn の最新も修正版を必須にしていない |

範囲内の更新で minor 以上をまたいだもの、依存構成が変わったものがあれば、ここに書く。

#### 依存を緩めた判断（overrides / exclude）

追加したものごとに、基準を満たした根拠と、公開者・差分の確認結果を書く。

### 対応しなかった脆弱性

| advisory | 深刻度 | パッケージ | 区分 | 理由 / 期日 |
| --- | --- | --- | --- | --- |
| [GHSA-...](URL) | low | `hono` | 待つ | 修正版 4.13.26 は YYYY-MM-DD 以降。`hono/aws-lambda` を使わず到達もしない |
| [GHSA-...](URL) | moderate | `esbuild` | 見送る | dev 専用で、脆弱な `serve` に到達しない |
| [GHSA-...](URL) | high | `<pkg>` | 要判断 | major 更新にコード修正が要る（何が壊れるか） |

次に `/fix-pnpm-audit` を実行する目安: YYYY-MM-DD（「待つ」の期日のうち一番早いもの）

## 受け入れ条件の確認

通したものだけにチェックを付ける。通していないものは、その理由を書く。

- [ ] 対応した脆弱性が `vp pm audit` に出ない
- [ ] cold cache での `vp install --frozen-lockfile`
- [ ] lockfile に `tarball:` の直書きがない
- [ ] `vp check`
- [ ] `vp run test`
- [ ] `vp run steiger`
- [ ] `vp run build`
- [ ] `vp run e2e`

## 見た目の変更

なし

## テスト・基準画像・CI 設定の変更

なし（`docker-compose.yml` の Playwright の版や、取り込んだ skill を揃えて変えたなら、ここに書く）

## 確認してほしいこと

要判断の項目、範囲を破った overrides など、人に判断を委ねる点を書く。

### 手動テスト

- [ ] `vp dlx shadcn add button` が成功する（cross-spawn・postcss-selector-parser の更新。shadcn CLI で使われる）
- この PR では確認できない: cross-spawn の脆弱性は Windows でしか起きない

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
