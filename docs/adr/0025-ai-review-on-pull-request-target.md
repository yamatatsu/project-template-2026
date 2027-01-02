# ADR 0025 — AI レビューを `pull_request_target` で起動し、Claude のトークンを main の run だけが使える environment に置く

- ステータス: **採用**（2027-01-02）
- 関連: [ADR 0016](0016-ai-review-on-actions.md)（決定 2 の、トークンの置き場所を置き換える）、
  [ADR 0020](0020-ai-review-triggers.md)（決定 1 の、PR が開かれたときの起動のしかたを置き換える。回す条件は変えない）、
  [ADR 0024](0024-launch-agents-from-issues.md)（「有効にする前に塞ぐ穴」）

## 背景

AI レビューは、PR が開かれたときに `pull_request` で動いていた。この event では PR 側のワークフローとスクリプトが動く。
そのため、リポジトリに書き込める人なら、次のことができた。

- ブランチに足したワークフローで、リポジトリの secret にある `CLAUDE_CODE_OAUTH_TOKEN` を読み出す。
- PR で `ai-review-verdict.mjs` を書き換え、ジョブの `statuses: write` で、別の PR の commit にも合格を書く。

environment の secret は、使える run のブランチを制限できる。ただし `pull_request` の run のブランチは
`refs/pull/<番号>/merge` なので、main だけに限ると、PR が開かれたときのレビューが動かない。

## 決定

1. **PR が開かれたときの AI レビューは `pull_request_target` で起動する。** どの契機でも、main のワークフローとスクリプトが動く。
   base が main ではない PR では、自動では回さない。
2. **`CLAUDE_CODE_OAUTH_TOKEN` は、main の run だけが使える environment `claude` に置く。** リポジトリの secret には置かない。
3. **作業場所の直下には main を取り出し、PR のファイルは `pr-head/` に置く。** PR のコードは実行しない。
   - 直下には規約と設定（`CLAUDE.md`・`.claude/`・`.mcp.json`）だけを残し、main のコードは消す。
   - `pr-head/` の中の `.claude/`・`CLAUDE.md`・`CLAUDE.local.md`・`AGENTS.md` は名前を変える。
   - シンボリックリンクは、ただのファイルとして置く。
4. **エージェントへの指示を変える PR も、どの契機でもレビューする。** 自動の再レビュー（`workflow_dispatch`）だけが止めていた。

## 理由

1. PR 側で何を書き換えても、動くものは変わらない。main を変えるには、人がマージする PR（ADR 0018）が要る。base が main では
   ない PR では、action が base のブランチから設定と指示を取り出すので、main に入っていないものが読み込まれる。この PR は
   判定も合格にならない。
2. ブランチに足したワークフローの run は main の run ではないので、environment を名乗っても secret を受け取れない。
3. `pull_request_target` のジョブは、secret と書き込み権限を持つ。Claude Code は、起動した場所の設定・hook・指示を読み込む。
   PR のファイルを直下に置くと、PR が書いた hook がその権限で動く。claude-code-action の `docs/security.md` も、直下には base を
   置き、PR のファイルはサブディレクトリに置くよう求めている。
   - action は直下の設定を base の版に戻すが、対象は決まった一覧だけで、`workflow_dispatch` の run では戻さない。
   - サブディレクトリに置くだけでは足りない。Claude Code は、読んだファイルと同じディレクトリの `CLAUDE.md`・rules・skill も
     指示として読み込む。名前を変えれば、レビューの対象として読めて、指示にはならない。
   - main のコードを残すと、検索で PR のコードと取り違え、古いコードを根拠に判定するおそれがある。
   - シンボリックリンクを残すと、PR の外のファイルを読ませて、コメントに書かせることができる。
4. 止めていたのは、`workflow_dispatch` の run が PR の指示を読み込むためだった。決定 3 でその理由が無くなる。

## 検討した代案

- **`pull_request` のまま、environment に `refs/pull/*/merge` も許可する**: PR に足したワークフローから読めるので、移す意味が無い。
- **`pull_request` のまま、判定のスクリプトだけを main から取り出す**: ワークフロー自体を書き換えれば避けられる。
- **PR のファイルを置かず、差分だけを読ませる**: 最も単純で安全だが、呼び出し元と呼び出し先を読めず、見つかる不具合が減る。
- **PR のファイルを直下に置き、action が設定を戻すのに任せる**: 理由 3 のとおり、戻さない run と、戻さないファイルがある。
- **`--add-dir pr-head` を付ける**（`docs/security.md` の例）: 作業場所の中にあるので、付けなくても読める。付けると、そこの
  skill が起動したときに読み込まれる。

## 受け入れる点

- ワークフローや準備のスクリプトを変える PR では、変更の結果をマージするまで確かめられない。
- 公開リポジトリでは、`pull_request_target` を許可する Actions のポリシーをオーナーが設定しないと動かない。
- PR の文章でレビューする AI を誘導する手口は、今までどおり防ぎきれない。渡す道具を読み取りとコメントに限って、被害を抑える。

## 見直す条件

- レビューに PR のコードの実行（テストや型チェック）が要るようになったとき。secret を持たないジョブに分ける。
- fork の PR を受けるようになったとき。
