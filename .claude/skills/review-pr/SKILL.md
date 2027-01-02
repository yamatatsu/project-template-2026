---
name: review-pr
description: 人が PR を確認するための手順。`/review-pr <PR 番号>` で呼ぶ。PR のローカル環境を worktree で起動し、人に渡された理由、人が確かめること、自動テストで確認済みの受け入れ条件、AI レビューの指摘をまとめて示す。
disable-model-invocation: true
argument-hint: <PR 番号>
---

# PR を確認する（人のレビューの準備）

対象の PR: `$ARGUMENTS`。番号が無ければユーザーに聞く。

このスキルは**レビューの準備**まで。承認・マージは人がする。PR にコメントやレビューを
書き込むのは、ユーザーに頼まれたときだけ。

## 1. PR を把握する

`gh pr view <番号> --json title,body,state,labels,comments,headRefName,baseRefName,files,statusCheckRollup` と `gh pr diff <番号>` で
読む。次を控える。

- **人に渡された理由**: ラベル `needs-human` があれば、「自動ではマージしない。」のコメントに書かれている。無ければ、
  `Auto merge` の最新の run の summary でこの PR の行を見る。「試運転」と出ていれば自動マージは止めてあり、すべての PR が
  人のマージ待ち。そうでなければ、そこに出ている待ちの理由（承認待ち・CI の途中など）を伝える。確認する間に自動で
  マージされるのを止めたければ、人が `needs-human` を付ける
- **受け入れテストの承認**: `apps/e2e/tests/acceptance/` の既存のファイルを変える・消す PR なら、`gh pr checks <番号>` の `acceptance-tests` を見る。
  新しいファイルを足すだけなら承認は要らず、条件を確かめているかは AI レビューの判定で見る。`pass` 以外は未承認として扱う。必須チェックではないので、未承認でも人はマージできてしまう
  - pending・失敗: PR の「受け入れテストの承認」のコメントで中身を見て、そこにある行をコメントすれば承認になる
  - チェックが無い: base が `main` でなければ承認できないので、先に `main` へ変える。`main` なら、承認のワークフローが動いていないか、途中で落ちている。コメントは無いか、古い commit を指している。
    `Acceptance approval` の run を調べて原因を伝える。中身は「Files changed」で見て、`/approve-tests <head の SHA>` を
    コメントすれば承認になる
- 本文の「受け入れ条件の確認」「見た目の変更」「テスト・基準画像・CI 設定の変更」「確認してほしいこと」
- CI の結果
- **申告の漏れ**: 差分にある既存のテストの変更・削除、基準画像の差し替え、E2E の seed と `global-setup`、CI・権限・lint の
  設定の変更が、本文の「テスト・基準画像・CI 設定の変更」に理由とともに書かれているか
- 変わった画面のルート。本文に無ければ、差分の `apps/frontend/src/app/routes/` と `pages/` から割り出す
  （ルートと画面の対応は `apps/frontend/CLAUDE.md` の表）

## 2. 確認用の環境を立てる

### 使う worktree を決める

`git rev-parse HEAD` と `gh pr view <番号> --json headRefOid`、`git status --short` を見て選ぶ。

| 今のセッション                                                     | 使う worktree                                      |
| ------------------------------------------------------------------ | -------------------------------------------------- |
| メインの checkout にいる                                           | 下の手順で確認用の worktree を作る                 |
| worktree に入っていて、HEAD が PR の先頭と同じ・未コミットの変更なし | その worktree をそのまま使う（PR を実装した直後など） |
| worktree に入っていて、上に当てはまらない                          | 作らずに止まり、新しいセッションで呼び直すよう頼む |

worktree に入ったセッションからは、その外の git 操作が拒否される。別のディレクトリから実行するなどして
迂回しない。

確認用の worktree は PR ごとに分ける（今の作業を止めずに済み、DB も分かれる）。メインの checkout のルートで:

```sh
git fetch origin pull/<番号>/head:review/pr-<番号>
git worktree add .claude/worktrees/review-pr-<番号> review/pr-<番号>
```

既にあれば `git -C .claude/worktrees/review-pr-<番号> pull --ff-only origin pull/<番号>/head` で最新にする
（失敗したら worktree を作り直す）。

### 起動して、使えることを確かめる

worktree の中で、順に:

1. `vp install`
2. `vp run local:env`（空いているポートで `.env` を作る。既にあれば作らない）
3. `vp run local:up`
4. `vp run dev` をバックグラウンドで起動し、`http://localhost:<DEV_PORT>/` が 200、`/api/me` が 401（未ログイン）を
   返すまで待つ。画面だけでなく API も見るのは、API が落ちていても画面の URL は 200 を返すため
5. `vp run e2e --project=auth`。DB を作り直して seed を入れ、admin と member で実際にログインする。環境を
   使い回すときも必ず流す（前回の確認や E2E が変えたデータを残さないため）

どれかが失敗したら、直すか原因を伝える。使えない環境の URL を渡さない。

## 3. AI レビュー

AI レビューは GitHub Actions（`AI review` ワークフロー）が PR にコメントする。`gh pr view <番号> --comments` と
`gh api repos/{owner}/{repo}/pulls/<番号>/comments` で「AI レビュー」の総括と行への指摘を読み、まとめて示す。

人がマージする領域の PR では、push の後の再レビューが自動で動かない。AI レビューがまだ無い・最新の push より古い
ときは、ユーザーに PR へ `/review` とコメントして再レビューを依頼するか聞く。急ぐなら、`code-review` スキルをこの PR を対象に呼ぶ。ただし、このセッションが PR を実装したなら
呼ばず、新しいセッションで呼ぶよう伝える（実装と別の文脈で見ることに意味があるため）。
結果は PR に書き込まず、ユーザーに渡す。

## 4. ユーザーに渡す

次の形で示す。

- **受け入れテストの承認**（未承認なら、いちばん先に）: 手順 1 で調べた状態と、承認の方法。
- **人に渡された理由**（その次に）: 理由ごとに、どの変更が当たり、何を判断すればよいかを書く。「エージェントへの指示を
  変えている」なら、以後の作業がどう変わるか。AI の判定なら、どの指摘が残っていて、正しいか。
- **開く URL**: `http://localhost:<DEV_PORT>`。ログインは `admin` / `admin`（管理者）、`member` / `member`。
- **人にしか確かめられないこと**（目立つように）: 自動テストが見ていない挙動、使い勝手や見た目の良し悪し、
  PR が受け入れた制約を許容できるか。変わったルートごとに、何をして何を見ればよいかを書く。admin と member で
  見え方が変わるなら両方。
- **自動テストで確認済みの受け入れ条件**（短く）: 条件 / 確かめているテスト。PR 本文の申告を写さず、そのテストが
  差分や既存のテストに実際にあり、条件を確かめていることを見てから載せる。見つからない条件は上の
  「人にしか確かめられないこと」へ移す。
- **注意して見る点**: 申告の漏れ、基準画像の変更、AI レビューの指摘、本文の「確認してほしいこと」。
- **レビューの独立性**: このセッションが PR を実装したなら、そう書く（まとめが第三者の目ではないため）。
- **片付け**: 確認が終わったら頼めば行うことを伝える。

## 5. 片付ける（ユーザーに頼まれたら）

1. `vp run dev` を止める（自分が起動したものだけ）。
2. worktree の中で `docker compose --profile e2e down -v`（`--profile e2e` が無いとブラウザのコンテナが残る）。
3. `git status --short` が空で、HEAD が push 済みであることを確かめる。残っている変更があれば消さずに聞く。
4. worktree を消す。
   - 確認用に作ったもの: メインの checkout のルートで `git worktree remove .claude/worktrees/review-pr-<番号>` と
     `git branch -D review/pr-<番号>`。
   - 実装に使っていたもの: PR がマージ前なら、レビューの指摘を直すのにまだ使うかもしれないので、消してよいか
     確かめてから消す。リモートのブランチは消さない。
