# ADR 0019 — 自動マージは予約せず、判定ジョブが条件のそろった commit を直接マージする

- ステータス: **採用**（2026-12-26）
- 関連: [ADR 0017](0017-auto-merge-first.md)（決定 5 の「auto-merge で行う」を具体化し、一部を変える）、
  [実装計画 0004](../plans/0004-auto-merge.md)

## 背景

ADR 0017 は、GitHub の auto-merge（必須チェックが通ったらマージする予約）を使うとしていた。判定は commit ごとに出るので、
予約した後に push されると、判定していない commit がマージされうる。また、`GITHUB_TOKEN` が起こした push では
workflow が起動しないので、自動マージした後の main の CI が動かない。

## 決定

1. **予約は使わず、条件がそろった時点でジョブがマージする。** 判定した commit を指定し、head が変わっていれば失敗させる。
2. **マージした後の main の CI は、ジョブが `workflow_dispatch` で起動する。** この起動は `GITHUB_TOKEN` でも効く。
3. **レビューの後に push された PR は、CI が通ってから自動で再レビューする。** 1 つの PR で 5 回までとし、超えたら人に渡す。
4. **マージの前に main を取り込むことは求めない。** main との組み合わせで壊れたら、main の CI で気付いて直す。

## 理由

1. push のたびに予約を取り消す処理が要らず、取り消しの漏れや競合が起きない。必須チェックも `ci-gate` のまま変えなくてよい。
2. 追加の秘密情報を持たずに済む。
3. 判定が古いまま止まると、直した PR がすべて人に渡る。push のたびにレビューするより、CI が通った後の方が費用が少ない。
4. 取り込みを求めると、1 つマージするたびに残りの PR で CI とレビューをやり直すことになる。

## 検討した代案

- **auto-merge を予約し、push で取り消す**: 理由 1 のとおり。`ai-review` と `acceptance-tests` を必須チェックにすれば
  取り消しは要らないが、文書だけの PR など判定が出ない PR を人もマージできなくなる。
- **GitHub App のトークンでマージする**: main の CI は普通に起動するが、秘密鍵の管理が増える。
- **merge queue を使う**: 組み合わせの問題も防げるが、個人アカウントのリポジトリでは使えない。

## 見直す条件

- 別々に通った PR の組み合わせで main が壊れることが続くとき。
- 再レビューの上限で人に渡る PR が目立つとき。

## 追記（2026-12-27）: `GITHUB_TOKEN` でのマージに伴う後始末も、判定ジョブが行う

初めての自動マージ（#72）で、`Closes` の Issue が閉じず、マージしたブランチも消えなかった。代案の GitHub App を含めて
調べ直し、**`GITHUB_TOKEN` のまま、足りない後始末を判定ジョブに足す**と決めた。

### 分かったこと

- **workflow が起動しない**のは、[公式ドキュメント](https://docs.github.com/en/actions/concepts/security/github_token)にある仕様
  （`workflow_dispatch` などを除く）。App か個人のトークンの利用が勧められている。
- **Issue とブランチが片付かない**ことは、公式ドキュメントに見つからなかった。根拠は公開リポジトリのマージ記録の集計。

  | マージした主体                                                              | ブランチが自動で消えた | Issue が自動で閉じた |
  | --------------------------------------------------------------------------- | ---------------------- | -------------------- |
  | `GITHUB_TOKEN`（[lanceheld/BP](https://github.com/lanceheld/BP/issues/92)） | 51 件中 0              | 7 件中 0             |
  | 人（同じリポジトリ）                                                        | 11 件中 11             | 5 件中 5             |
  | GitHub App（[zio/zio](https://github.com/zio/zio/pull/11255)）              | 39 件中 39             | 対象なし             |
  | GitHub App（aws/aws-cdk・aws/jsii の Mergify）                              | 判別できない           | 27 件で確認          |

  [トークンだけを変えた第三者の実験](https://github.com/topcoder1/ci-workflows/pull/217)でも、`GITHUB_TOKEN` では 4 件とも
  ブランチが残り、個人のトークンでは 5 件とも消えた。

- **GitHub の auto-merge に替えても解決しない。** どの PR を人に渡すかは決めないので判定は要るままで、`GITHUB_TOKEN` で予約すれば
  同じ問題が起きる。書き込み権限のある人の push では[予約が解除されない](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)ことも、理由 1 のとおり。

### GitHub App にしない理由

後始末（main の CI の起動・Issue・ブランチ）は要らなくなるが、App の作成と権限の管理、期限の無い秘密鍵の保管と入れ替えが
増える。後始末のコードは短く、失敗してもマージは済んでいて、ジョブの失敗で気付ける。

### 安全性

- `GITHUB_TOKEN` はジョブの終了で失効し、盗まれて困る長期の鍵を持たない。後始末のために増やした権限も無い。
- 判定ジョブは main の workflow とスクリプトだけで動き、PR のコードを実行しない。
- **書き込み権限のある人は信頼する前提**に立つ。その人は、自分のブランチに置いた workflow から `github-actions[bot]` として
  判定（`ai-review` など）を書けるので、判定を偽れる。マージだけを App に替えても、この前提は変わらない。

### 見直す条件（追加）

- 信頼できない人やエージェントに、書き込み権限を渡すとき。
- `GITHUB_TOKEN` では行われない後始末が、さらに見つかったとき。
- GitHub の挙動が変わり、判定ジョブの後始末が要らなくなったとき。
