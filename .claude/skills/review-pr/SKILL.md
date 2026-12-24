---
name: review-pr
description: 人が PR を確認するための手順。`/review-pr <PR 番号>` で呼ぶ。PR を専用の worktree に取り出してローカル環境を起動し、確認する画面と受け入れ条件の一覧、AI レビューの指摘をまとめて示す。
disable-model-invocation: true
argument-hint: <PR 番号>
---

# PR を確認する（人のレビューの準備）

対象の PR: `$ARGUMENTS`。番号が無ければユーザーに聞く。

このスキルは**レビューの準備**まで。承認・マージは人がする。PR にコメントやレビューを
書き込むのは、ユーザーに頼まれたときだけ。

## 1. PR を把握する

`gh pr view <番号> --json title,body,headRefName,baseRefName,files,statusCheckRollup` と `gh pr diff <番号>` で
読む。次を控える。

- 本文の「受け入れ条件の確認」「見た目の変更」「テスト・基準画像・CI 設定の変更」「確認してほしいこと」
- CI の結果。`guarded-paths` が失敗していれば、対象ファイルが本文で申告されているか突き合わせる
- 変わった画面のルート。本文に無ければ、差分の `apps/frontend/src/app/routes/` と `pages/` から割り出す
  （ルートと画面の対応は `apps/frontend/CLAUDE.md` の表）

## 2. 確認用の環境を立てる

PR ごとに worktree を分ける（今の作業を止めずに済み、DB も分かれる）。メインの checkout のルート
（`dirname "$(git rev-parse --path-format=absolute --git-common-dir)"`）で:

```sh
git fetch origin pull/<番号>/head:review/pr-<番号>
git worktree add .claude/worktrees/review-pr-<番号> review/pr-<番号>
```

既にあれば `git -C .claude/worktrees/review-pr-<番号> pull --ff-only origin pull/<番号>/head` で最新にする
（失敗したら worktree を作り直す）。

worktree の中で、順に:

1. `vp install`
2. `vp run local:env`（空いているポートで `.env` を作る。既にあれば作らない）
3. `vp run local:up`
4. `vp run db:migrate` → `vp run db:seed`
5. `vp run dev` をバックグラウンドで起動し、`.env` の `DEV_PORT` の URL が応答するまで待つ

## 3. AI レビュー

AI レビューは GitHub Actions（`AI review` ワークフロー）が PR にコメントする。`gh pr view <番号> --comments` と
`gh api repos/{owner}/{repo}/pulls/<番号>/comments` で「AI レビュー」の総括と行への指摘を読み、まとめて示す。

AI レビューがまだ無い（ワークフローが動いていない・最新の push より古い）ときは、ユーザーに `ai-review` ラベルを
付け直すか聞く。急ぐなら、このセッションで `code-review` スキルをこの PR を対象に呼ぶ（実装したセッションとは
文脈が別なので代わりになる）。その結果は PR に書き込まず、ユーザーに渡す。

## 4. ユーザーに渡す

次の形で示す。

- **開く URL**: `http://localhost:<DEV_PORT>`。ログインは `admin` / `admin`（管理者）、`member` / `member`。
- **画面で確かめること**: 変わったルートごとに、何をすればよいか（受け入れ条件から導く）。
  admin と member で見え方が変わる変更なら両方。
- **受け入れ条件の表**: 条件 / エージェントの申告 / 人が確かめる方法。
- **注意して見る点**: `guarded-paths` の対象と本文の申告が合っているか、基準画像の変更、AI レビューの指摘、
  本文の「確認してほしいこと」。
- **片付け**: 確認が終わったら、worktree の中で `docker compose down -v`、ルートで
  `git worktree remove .claude/worktrees/review-pr-<番号>` と `git branch -D review/pr-<番号>`。
  ユーザーが頼めば代わりに行う（`vp run dev` はこのセッションで止める）。
