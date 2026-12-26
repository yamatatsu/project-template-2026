---
name: open-pr
description: このリポジトリ（project-template-2026）で、実装を終えてから PR を作り CI が通るまでの手順。検証（vp check / test / steiger / E2E / 基準画像）、コミット、PR テンプレートの埋め方、CI の見届けと失敗時の直し方をまとめる。以下のいずれかのとき必ず読むこと —— (1) 実装が終わってコミット・push・PR 作成に進む、(2) 「PR を作って」「出して」と頼まれた、(3) PR の CI（check / e2e / guarded-paths / ci-gate）が落ちて直す、(4) スクリーンショットの基準画像を更新するか迷う。マージはこの手順に含まない。
---

# PR を作る

`main` への変更は PR 経由で入れ、**マージは人がする**（[ADR 0014](../../../docs/adr/0014-pr-based-flow-and-quality-gates.md)）。
この手順は PR を作り、CI が通ったのを見届けて人に渡すところまで。

## 1. ブランチ

- `main` 上にいたら、`origin/main` から `<type>/<内容>` のブランチを切る（type はコミットメッセージの type。
  例: `feat/task-search`）。
- 新しい worktree なら、先に `vp install` → `vp run local:env` → `vp run local:up`。

## 2. テストを足したか

機能の追加・変更なら、先に `acceptance-tests` skill で受け入れテストを書く。

ルート `CLAUDE.md`「テストの置き場所」の表に変更を当て、該当する層のテストを足す（書き方はそれぞれの
skill / `CLAUDE.md`）。足さなかった層があれば、なぜ不要かを PR の「受け入れ条件の確認」に書く。

## 3. 検証（ルートから）

| 何を変えたか                         | 通すもの                                                     |
| ------------------------------------ | ------------------------------------------------------------ |
| 常に                                 | `vp check`・`vp run test`                                    |
| `apps/frontend`                      | 上に加えて `vp run steiger`                                  |
| アプリの挙動（frontend / backend / db） | 上に加えて `vp run e2e`                                     |

- 依頼に受け入れ条件があれば、満たしたかを自分で確かめる（テストで、または `vp run dev` で動かして）。
  確かめ方は PR 本文に書くので、控えておく。
- **E2E が落ちたら、まず実装を疑う。** テストの assertion や基準画像を書き換えて通さない。
- 見た目を**意図して**変えたときだけ `vp run e2e:update-snapshots` で基準画像を撮り直す。撮り直したら
  `git status` で変わった画像を確かめ、**その画像を Read で開いて**意図どおりかを見る。意図していない画面の
  画像が変わっていたら、撮り直しをやめて原因を直す。

## 4. コミット

- メッセージは日本語、`<type>: <内容>`。pre-commit / commit-msg フックが落ちたら、`--no-verify` で迂回せず
  原因を直して再コミットする。

## 5. PR を作る

`git push -u origin <branch>` のあと `gh pr create --base main` で作る。本文は
[`.github/pull_request_template.md`](../../../.github/pull_request_template.md) の見出しをすべて残して埋める。

- **受け入れ条件の確認**: 条件ごとに、満たしたかと確かめ方（どのテスト・どの操作）を書く。確かめていない
  ものはチェックを付けず、そう書く。
- **見た目の変更**: 変わる画面のルートを書く。人が画面で確かめるときの入口になる。撮り直した基準画像は、
  どれをなぜ変えたかを書く。無ければ「なし」。
- **テスト・基準画像・CI 設定の変更**: 既存テストの変更・削除、基準画像、`.github/`、`.claude/settings.json`、
  `.claude/hooks/`、lint の設定、E2E の前提（`packages/db/src/seed.ts`・`apps/e2e/global-setup.ts`）を変えたら、何をなぜ変えたかを書く。CI の `guarded-paths` がここを突き合わせる
  入口になる。テストの追加だけなら「なし」でよい。
- **確認してほしいこと**: 判断を人に委ねた点、自信のない点。

完成した PR は draft にしない（E2E と AI レビューは draft では動かない）。途中で見せたいときだけ `--draft` で作る。
アプリに関わる変更の draft では、E2E を走らせていないので `ci-gate` が失敗する。ready にすれば走り直す。
base は `main` にする。別のブランチを base にした PR は `ci-gate` が通らず、`main` に変えた後に push か reopen が要る。

## 6. CI を見届ける

`gh pr checks <番号> --watch` で待つ。

| チェック        | 落ちたら                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `check`         | ログを読んで直す                                                                               |
| `e2e`           | run のサマリーに差分の出た画面と artifact へのリンクがある。`gh run download` で落として原因を直す |
| `guarded-paths` | 保護対象を変えたことを示すだけで、マージは止めない。PR 本文で申告していれば対応不要            |
| `acceptance-tests` | 受け入れテストを変えた PR で、人の承認を待っている。ユーザーに承認を頼む（`acceptance-tests` skill）。エージェントは `/approve-tests` を書かない |
| `ci-gate`       | 上のどれかの結果。個別のチェックを見る                                                         |
| `AI review`     | 必須ではない。PR に付いた指摘を読み、正しいものは直す。直さないものは理由を PR に返信する。再レビューの依頼（`/review` のコメント）は人がするので、エージェントは書かない |

直したら同じブランチに追加コミットして push する（force push しない）。

## 7. 人に渡す

ユーザーに次を伝えて終える。**マージはしない**（`gh pr merge` は settings で拒否される）。

- PR の URL と CI の結果
- 人が画面で確かめるべきルートと受け入れ条件（`/review-pr <番号>` で確認用の環境を立てられる）
- 判断を委ねた点
