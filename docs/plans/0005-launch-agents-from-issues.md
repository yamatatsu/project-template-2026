# 実装計画 0005 — Issue からのエージェントの自動起動

- ステータス: **準備中**（2027-01-02）。ステップ 1・2 は #133、ステップ 3 は #141、ステップ 4 は #136 で行う。
- 根拠: [ADR 0024](../adr/0024-launch-agents-from-issues.md)。土台は[実装計画 0004](0004-auto-merge.md)の自動マージ。

このドキュメントは**上から順に進める**ことを前提に並べてある。各ステップの「受け入れ条件」を満たしてから次へ進む。

## ステップ 1: オーナーが設定する

どれもブラウザで行う。エージェントが使う `gh` のトークンには、設定や変数を変える権限を与えない（与えると、エージェントが
自分で起動や権限を変えられる）。

1. リポジトリの Settings → Actions → General → `Workflow permissions` で、
   `Allow GitHub Actions to create and approve pull requests` にチェックを入れて保存する。その上の既定の権限は
   `Read repository contents and packages permissions` のまま変えない。

   計画 0003 で切った設定を戻すことになる。承認もできるようになるが、このリポジトリは承認を必須にしていない。

secret は増えない（`CLAUDE_CODE_OAUTH_TOKEN` は AI レビューで登録済みのものを使い、ステップ 3 で置き場所を移す）。起動を有効にするリポジトリ変数
`AGENT_LAUNCH` は、ステップ 4 が終わってから `true` で作る。

### 止め方

| したいこと                | 操作                                                                              |
| ------------------------- | --------------------------------------------------------------------------------- |
| 新しい起動を止める        | リポジトリ変数 `AGENT_LAUNCH` を消す                                              |
| 動いている run を止める   | Actions の画面で `Cancel workflow` を押す                                         |
| PR を作れないようにする   | ステップ 1 のチェックを外す                                                       |
| マージも止める            | リポジトリ変数 `AUTO_MERGE` を消す                                                |
| Claude のトークンが漏れた | Claude のアカウントでトークンを無効にし、secret を作り直す（AI レビューも止まる） |

## ステップ 2: 試作で確かめる

ブランチ `prototype/agent-app` の workflow で確かめる。Claude による実装は動かさない。PR は main に向けて作るが、今の
自動マージの判定は bot の PR を人に渡すので、マージされない。

| 確かめること                                                                                | 結果                                                                                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `contents: read` のトークンで、push・status・コメント・PR の作成・workflow の起動ができない | 確認済み（[run](https://github.com/yamatatsu/project-template-2026/actions/runs/53273178355)）    |
| `GITHUB_TOKEN` で、workflow を足す push が拒否される                                        | 確認済み（[run](https://github.com/yamatatsu/project-template-2026/actions/runs/53273178355)）    |
| `GITHUB_TOKEN` で PR を作れ、`acceptance-tests` を付けられる                                | 確認済み（[#142](https://github.com/yamatatsu/project-template-2026/pull/142)）                   |
| `workflow_dispatch` で、人の承認なしに CI が始まる                                          | 確認済み（[#142](https://github.com/yamatatsu/project-template-2026/pull/142)）                   |
| 起動した `ci-gate` が、ruleset の必須チェックとして認められる                               | **認められない**（[#142](https://github.com/yamatatsu/project-template-2026/pull/142)。下に書く） |
| `workflow_dispatch` で、AI レビューが最後まで動く                                           | 確認済み（[#142](https://github.com/yamatatsu/project-template-2026/pull/142)）                   |
| `ci-gate` の結果を commit status に書き写すと、必須チェックとして認められる                 | 確認済み（[run](https://github.com/yamatatsu/project-template-2026/actions/runs/53278659200)）    |
| 承認待ちの run が残っても、上の妨げにならない                                               | 確認済み（[#142](https://github.com/yamatatsu/project-template-2026/pull/142)）                   |

**`ci-gate` は成功したが、PR は `BLOCKED` のままだった。** `workflow_dispatch` で動いたチェックは、PR に表示されず、ruleset の
必須チェックも満たさない（[公式の説明](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)）。
同じ名前の status を `GITHUB_TOKEN` で書くと、`failure` では `BLOCKED` のまま、`success` では必須チェックを満たしてマージできる
状態になった（必須でない `ai-review` が不合格なので `UNSTABLE`）。この方法を ADR 0024 の決定 3 とした。

既存の記録から分かっていること（2027-01-02）:

- `GITHUB_TOKEN` で起動した CI が終わっても、`auto-merge.yml` は `workflow_run` で始まらない（2027-01-01 の main の CI）。
- 権限を調べる API は bot に `none` を返すので、今の `auto-merge.mjs` は bot の PR を人に渡す。

受け入れ条件: 表のすべてを確かめ、ADR 0024 の前提と違えば ADR を直す。試作の PR とブランチは消した（run の記録は残る）。

## ステップ 3: AI レビューの穴を塞ぐ（#141）

AI レビューを `pull_request_target` で起動し、`CLAUDE_CODE_OAUTH_TOKEN` を main の run だけが使える environment `claude` に移す
（[ADR 0025](../adr/0025-ai-review-on-pull-request-target.md)）。エージェントの「実装する」ジョブも、同じ environment のトークンを使う。

受け入れ条件: [#141](https://github.com/yamatatsu/project-template-2026/issues/141) の受け入れ条件を満たす。

## ステップ 4: 実装で満たすこと（#136）

ADR 0024 の決定のうち、有効にする前に欠かせないもの。

- 「選ぶ」ジョブが、着手の対象かを `issue-ready.mjs check`（#134）で判定する。加えて、ラベルを付けた人・Issue の作成者・最後の編集者の権限と、ラベルの後の編集を確かめる。これにテストがある。
- 「出す」ジョブの検査（ADR 0024 の決定 5）にテストがある。差分は、当てた後の git の記録で調べる（差分の文字列を読み解かない）。
- 「実装する」ジョブに `cache-mode: read` を付ける。CI の actionlint がこの指定を誤りとするなら、対応した版に上げる。
- エージェントの会話の記録を、ログにも artifact にも出さない（公開リポジトリでは誰でも読める）。
- `ci.yml` は、`workflow_dispatch` で main 以外に対して動いたときだけ、最後に `auto-merge.yml` を起動する。`actions: write` は
  そのジョブだけに渡し、checkout しない。
- `auto-merge.mjs` が、ADR 0024 の決定 4 の PR だけを許す。
- `auto-merge.mjs` が、決定 4 の PR の `ci-gate` を status に書き写す。人に渡す PR にも書く（書かないと人もマージできない）。
  成功・失敗・対象外の PR・`pull_request` の `ci-gate` が失敗している場合のテストがある。
- 起動を待つ run は 1 つしか残らないので（`concurrency`）、毎回すべての `ready` の Issue を見て、古いものから 1 件選ぶ。
- 実測した時間と費用で、ADR 0024 の上限を見直す。
