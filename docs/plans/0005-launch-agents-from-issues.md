# 実装計画 0005 — Issue からのエージェントの自動起動

- ステータス: **準備中**（2027-01-02）。ステップ 1・2 は #133、ステップ 3 は #134 と #136 で行う。
- 根拠: [ADR 0024](../adr/0024-launch-agents-from-issues.md)。土台は[実装計画 0004](0004-auto-merge.md)の自動マージ。

このドキュメントは**上から順に進める**ことを前提に並べてある。各ステップの「受け入れ条件」を満たしてから次へ進む。

## ステップ 1: オーナーが設定する

どれもブラウザで行う。エージェントが使う `gh` のトークンには、変数・secret・environment を変える権限を与えない
（与えると、エージェントが自分で起動や権限を変えられる）。

1. **GitHub App を作る。** <https://github.com/settings/apps/new> で次のように設定し、`Create GitHub App` を押す。
   - GitHub App name: 好きな名前（GitHub 全体で一意。PR の作成者として `<名前>[bot]` と表示される）
   - Homepage URL: このリポジトリの URL
   - Webhook: `Active` を外す
   - Repository permissions: `Pull requests` だけを `Read and write` にする（`Metadata: Read-only` は自動で付く）。
     ほかは `No access` のままにする
   - Where can this GitHub App be installed?: `Only on this account`
2. **秘密鍵を作る。** 作成後の画面の `Private keys` で `Generate a private key` を押すと、`.pem` がダウンロードされる。
   同じ画面の `Client ID` と、URL の末尾の名前（`https://github.com/settings/apps/<slug>`）を控える。
3. **インストールする。** 左の `Install App` から自分のアカウントを選び、`Only select repositories` でこのリポジトリだけを
   選ぶ。
4. **environment を作る。** リポジトリの Settings → Environments → `New environment` で `agent` を作る。
   - `Deployment branches and tags` を `Selected branches and tags` にし、`main` を足す。試作の間だけ
     `prototype/agent-app` も足す
   - `Environment secrets` に `AGENT_APP_PRIVATE_KEY` を足し、`.pem` の中身をすべて貼る
5. **ダウンロードした `.pem` を消す。** 無くしたら、新しい鍵を作って入れ替えられる。
6. **リポジトリ変数を足す。** Settings → Secrets and variables → Actions → Variables で、environment ではなく
   `Repository variables` に足す。どちらも秘密ではない。
   - `AGENT_APP_CLIENT_ID`: 2 で控えた Client ID
   - `AGENT_APP_SLUG`: 2 で控えた slug（`[bot]` は付けない）

`CLAUDE_CODE_OAUTH_TOKEN` は AI レビューで登録済みのものを使う。起動を有効にする変数 `AGENT_LAUNCH` は、ステップ 3 が
終わるまで作らない。

受け入れ条件: App の権限が `Pull requests` と `Metadata` だけで、このリポジトリだけに入っている。`agent` の secret を
使えるブランチが限られている。

### 止め方

| したいこと              | 操作                                                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 新しい起動を止める      | リポジトリ変数 `AGENT_LAUNCH` を消す                                                                                          |
| 動いている run を止める | Actions の画面で `Cancel workflow` を押す                                                                                     |
| 鍵の漏えいが疑われる    | 自分の Settings → Applications で App の `Configure` を開き、`Suspend` する。App の設定の `Private keys` で鍵を消して作り直す |
| マージも止める          | リポジトリ変数 `AUTO_MERGE` を消す                                                                                            |

## ステップ 2: 試作で確かめる

ブランチ `prototype/agent-app` の workflow が、ブランチを `GITHUB_TOKEN` で push し、PR を App で作る。Claude による実装は
動かさない。main に入れずに試すため、PR の base もこのブランチにする（`ci-gate` は base が `main` でないので失敗する。
始まることだけを見る）。

| 確かめること                                                                   | 結果   |
| ------------------------------------------------------------------------------ | ------ |
| `Pull requests: write` だけの App が、PR を作れる                              | 未確認 |
| その PR で、人の承認なしに CI が始まる                                         | 未確認 |
| `allowed_bots` に App を足すと、AI レビューが最後まで動く                      | 未確認 |
| App のトークンで、commit status を書けない                                     | 未確認 |
| App のトークンで、ファイルを push できず、PR をマージできない                  | 未確認 |
| `GITHUB_TOKEN` で、workflow を足す push が拒否される                           | 未確認 |
| App の投稿の `author_association` が、承認を受け付ける値（`OWNER` など）でない | 未確認 |

手元で確かめたこと（2027-01-02）: 権限を調べる API は、bot に対して `none` を返す（`dependabot[bot]` などで確認）。
そのため今の `auto-merge.mjs` は、App の PR を「作成者に書き込み権限が無い」として人に渡す。

受け入れ条件: 表のすべてを確かめ、ADR 0024 の前提と違えば ADR を直す。終わったら試作の PR・ブランチと、`agent` に足した
`prototype/agent-app` の許可を消す。

## ステップ 3: 実装で満たすこと（#134・#136）

ADR 0024 の決定のうち、有効にする前に欠かせないもの。

- `ai-review.yml` が、判定のスクリプト（`ai-review-verdict.mjs`）を PR ではなく main から取る。
- `ai-review.yml` の `allowed_bots` と `auto-merge.mjs` の作成者の判定が、`AGENT_APP_SLUG` の App だけを許す。
- 「出す」ジョブは、`.github/` の変更を含む差分を PR にせず、エージェントの成果物の中のコードを実行しない。
- 「選ぶ」ジョブは、ラベルを付けた人・Issue の作成者・最後の編集者の権限と、ラベルの後の編集を確かめる。これにテストがある。
- 起動を待つ run は 1 つしか残らないので（`concurrency`）、毎回すべての「着手可」の Issue を見て、古いものから 1 件選ぶ。
- 実測した時間と費用で、ADR 0024 の上限を見直す。
