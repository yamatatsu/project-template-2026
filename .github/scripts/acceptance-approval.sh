#!/usr/bin/env bash
# PR が変えた受け入れテストが、人に承認された中身のままかを判定し、commit status・コメント・ラベルに出す。
#
#   acceptance-approval.sh check            今の head を判定する
#   acceptance-approval.sh approve [<sha>]  その commit（省略時は head）の中身を承認してから判定する
#
# 必要な環境変数: GH_TOKEN, REPO（owner/name）, PR_NUMBER, DEFAULT_BRANCH
# PR のコードは実行せず、git の差分として読むだけにする（書き込み権限のある token で動くため）。
set -euo pipefail

ACCEPTANCE_DIR=apps/e2e/tests/acceptance
RESULT_CONTEXT=acceptance-tests
APPROVED_CONTEXT=acceptance-tests/approved
WAITING_LABEL=needs-approval
COMMENT_MARKER='<!-- acceptance-tests-approval -->'
BOT='github-actions[bot]'
# GitHub のコメントの上限（65,536 文字）に、前後の文章の分の余裕を残す。
MAX_DIFF_CHARS=50000

main() {
  local mode=$1 requested=${2:-}
  load_pr
  # status は PR ではなく commit に付く。別の base との差分で「変更はない」と付けると、同じ commit の main 向けの
  # PR でも効いてしまうので、判定しない（base を main に変えると、edited で判定し直される）。
  if [ "$BASE" != "origin/$DEFAULT_BRANCH" ]; then
    if [ "$mode" = approve ]; then reject "base が \`$DEFAULT_BRANCH\` ではない PR は承認できない。"; fi
    echo "base が $DEFAULT_BRANCH ではないので判定しない"
    return
  fi
  if [ "$mode" = approve ]; then approve "$requested"; fi
  check
}

load_pr() {
  local pr
  pr=$(gh api "repos/$REPO/pulls/$PR_NUMBER" -q '[.head.sha, .base.ref] | @tsv')
  HEAD_SHA=$(printf '%s' "$pr" | cut -f1)
  BASE=origin/$(printf '%s' "$pr" | cut -f2)
  LABELS=$(gh api "repos/$REPO/issues/$PR_NUMBER/labels" -q '.[].name')
  git fetch -q origin "+refs/heads/${BASE#origin/}:refs/remotes/$BASE" "refs/pull/$PR_NUMBER/head"
}

approve() {
  local sha=$HEAD_SHA
  if [ -n "$1" ]; then
    # 読み取れない指定を head の承認とみなすと、見た後に push された中身まで承認してしまう。
    [[ $1 =~ ^[0-9a-f]{7,40}$ ]] ||
      reject 'commit の指定を読み取れない。小文字の 16 進 7〜40 桁を、記号で囲まずに書く。'
    sha=$(git rev-parse --verify -q "$1^{commit}") || reject '指定された commit が見つからない。'
    git merge-base --is-ancestor "$sha" "$HEAD_SHA" ||
      reject '指定された commit は、今のこの PR に含まれていない（rebase などで無くなった場合も含む）。'
  fi
  set_status "$sha" "$APPROVED_CONTEXT" success "$(digest "$sha")"
}

reject() {
  gh api -X POST "repos/$REPO/issues/$PR_NUMBER/comments" --silent \
    -f body="受け入れテストは**承認されていない**。$1"
  echo "承認しない: $1"
  exit 1
}

check() {
  if [ -z "$(changes "$HEAD_SHA")" ]; then
    set_status "$HEAD_SHA" "$RESULT_CONTEXT" success '受け入れテストの変更はない'
    finish '受け入れテストの変更は無くなったので、承認は要らない。'
    return
  fi

  local current last_approved='' sha approved
  current=$(digest "$HEAD_SHA")
  for sha in $(git rev-list "$BASE..$HEAD_SHA"); do
    approved=$(approved_digests "$sha")
    if printf '%s\n' "$approved" | grep -qxF "$current"; then
      set_status "$HEAD_SHA" "$RESULT_CONTEXT" success "承認済み（${sha:0:7} の時点と同じ中身）"
      finish "承認済み（\`${sha:0:7}\` の時点と同じ中身）。"
      return
    fi
    if [ -n "$approved" ] && [ -z "$last_approved" ]; then last_approved=$sha; fi
  done

  set_status "$HEAD_SHA" "$RESULT_CONTEXT" pending '人の承認待ち（/approve-tests）'
  request_approval "$last_approved"
}

finish() {
  if head_moved; then recheck; return; fi
  update_comment "$1"
  if is_waiting; then
    gh api -X DELETE "repos/$REPO/issues/$PR_NUMBER/labels/$WAITING_LABEL" --silent
  fi
}

request_approval() {
  if head_moved; then recheck; return; fi
  local since=$1 heading from
  if [ -n "$since" ]; then
    heading="承認した \`${since:0:7}\` の後に、受け入れテストが変わった。**下はその後の差分だけ。** 変えた理由は PR の本文にある。"
    from=$since
  else
    heading='この PR は受け入れテストを変えている。受け入れ条件を正しく確かめているかを見て承認する。'
    from=$(git merge-base "$BASE" "$HEAD_SHA")
  fi

  local diff
  diff=$(git diff --no-renames "$from" "$HEAD_SHA" -- "$ACCEPTANCE_DIR")
  if [ "${#diff}" -gt "$MAX_DIFF_CHARS" ]; then
    diff="${diff:0:$MAX_DIFF_CHARS}"$'\n（長いので以降は省略。続きは「Files changed」で見る）'
  fi

  # コメントの書き換えでは通知が届かないので、人の番になったときは新しく付ける。既に待っている間の push では、
  # 何度も通知しないように書き換える。
  local write=update_comment
  if ! is_waiting; then write=create_comment; fi

  # テストに含まれる ``` でコードブロックが閉じないよう、長いフェンスで囲む。
  $write "$heading

承認するには、この行をコメントする:

\`\`\`
/approve-tests ${HEAD_SHA:0:12}
\`\`\`

<details open><summary>受け入れテストの差分</summary>

~~~~~~~~~~diff
$diff
~~~~~~~~~~

</details>"
  if [ "$write" = create_comment ]; then add_waiting_label; fi
}

# 承認と push の run は並行に動く。古い head の結果でコメントとラベルを書くと、承認待ちなのにラベルが外れたり、
# 記録したばかりの承認が新しい head に反映されなかったりする。
head_moved() {
  [ "$(gh api "repos/$REPO/pulls/$PR_NUMBER" -q .head.sha)" != "$HEAD_SHA" ]
}

recheck() {
  echo '判定の途中で push されたので、新しい head で判定し直す'
  load_pr
  check
}

# ラベルはコメントの後に付ける。逆にすると、コメントに失敗したとき、次の判定でも通知されない。
add_waiting_label() {
  if ! gh api "repos/$REPO/labels/$WAITING_LABEL" --silent 2>/dev/null; then
    gh api -X POST "repos/$REPO/labels" --silent -f name="$WAITING_LABEL" -f color=fbca04 \
      -f description='人が受け入れテストを読んで承認する'
  fi
  gh api -X POST "repos/$REPO/issues/$PR_NUMBER/labels" --silent -f "labels[]=$WAITING_LABEL"
}

is_waiting() {
  printf '%s\n' "$LABELS" | grep -qxF "$WAITING_LABEL"
}

# PR が base に対して変えた受け入れテストの、変更後の中身・種類・パス。main を取り込んでも、同じファイルが
# main 側で変わっていなければ結果は変わらない。
changes() {
  git diff --raw --no-renames --abbrev=40 "$BASE...$1" -- "$ACCEPTANCE_DIR" | cut -d' ' -f2,4-
}

digest() {
  changes "$1" | git hash-object --stdin
}

# 承認の記録は、この workflow が書いた status だけを信じる（手元の token で書いた status は作成者が違う）。
approved_digests() {
  gh api --paginate "repos/$REPO/commits/$1/statuses" \
    -q ".[] | select(.context == \"$APPROVED_CONTEXT\" and .creator.login == \"$BOT\") | .description"
}

set_status() {
  gh api -X POST "repos/$REPO/statuses/$1" --silent \
    -f context="$2" -f state="$3" -f description="$4"
  echo "$2: $3 $4"
}

# 最後に付けたコメントを書き換える。無ければ何もしない。
update_comment() {
  local id
  id=$(gh api --paginate "repos/$REPO/issues/$PR_NUMBER/comments" \
    -q ".[] | select(.user.login == \"$BOT\" and (.body | startswith(\"$COMMENT_MARKER\"))) | .id" | tail -n 1)
  if [ -n "$id" ]; then
    gh api -X PATCH "repos/$REPO/issues/comments/$id" --silent -f body="$(comment_body "$1")"
  fi
}

create_comment() {
  gh api -X POST "repos/$REPO/issues/$PR_NUMBER/comments" --silent -f body="$(comment_body "$1")"
}

comment_body() {
  printf '%s\n## 受け入れテストの承認\n\n%s' "$COMMENT_MARKER" "$1"
}

main "$@"
