#!/usr/bin/env bash
# PR が変えた既存の受け入れテストが、人に承認された中身のままかを判定し、commit status・コメント・ラベルに出す。
# 新しく足しただけのファイルは対象にせず、AI レビューの判定に任せる（docs/adr/0023-approve-only-changed-acceptance-tests.md）。
#
#   acceptance-approval.sh check            今の head を判定する
#   acceptance-approval.sh approve [<sha>]  その commit（省略時は head）の中身への承認を記録する（判定はしない）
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
  if [ "$mode" = approve ]; then approve "$requested"; else check; fi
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
    set_status "$HEAD_SHA" "$RESULT_CONTEXT" success '既存の受け入れテストの変更はない'
    finish '既存の受け入れテストの変更は無くなったので、承認は要らない。'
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
    # 先の PR が main へ入ると、承認したときは新しかったファイルが対象に加わる。その承認を起点にすると、まだ見せて
    # いない変更が差分に出ないので、今の main を基準にしても承認した中身と同じものだけを起点にする。
    if [ -z "$last_approved" ] && printf '%s\n' "$approved" | grep -qxF "$(digest "$sha")"; then
      last_approved=$sha
    fi
  done

  set_status "$HEAD_SHA" "$RESULT_CONTEXT" pending '人の承認待ち（/approve-tests）'
  request_approval "$last_approved"
}

finish() {
  update_comment "$1"
  if is_waiting; then
    gh api -X DELETE "repos/$REPO/issues/$PR_NUMBER/labels/$WAITING_LABEL" --silent
  fi
}

request_approval() {
  local since=$1 heading from
  if [ -n "$since" ]; then
    heading="承認した \`${since:0:7}\` の後に、既存の受け入れテストの変更が変わった。**下はその後の差分だけ。** 変えた理由は PR の本文にある。"
    from=$since
  else
    heading='この PR は既存の受け入れテストを変えている。過去に了承した振る舞いを、意図せず緩めていないかを見て承認する。'
    from=$(git merge-base "$BASE" "$HEAD_SHA")
  fi

  # 承認した後に元へ戻したファイルも差分に出るように、両方の時点で変えていたファイルを合わせる。
  local diff path paths=()
  while IFS= read -r -d '' path; do paths+=("$path"); done < <(changed_paths "$from"; changed_paths "$HEAD_SHA")
  diff=$(git --literal-pathspecs diff --no-renames "$from" "$HEAD_SHA" -- "${paths[@]}")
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

新しく足したファイルは、承認の対象ではないので下の差分に含まない。移動したファイルは、元のファイルの削除として出る。

<details open><summary>既存の受け入れテストの差分</summary>

~~~~~~~~~~diff
$diff
~~~~~~~~~~

</details>"
  if [ "$write" = create_comment ]; then add_waiting_label; fi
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

# PR が base に対して変えた既存の受け入れテストの、変更後の中身・種類・パス。main を取り込んでも、同じファイルが
# main 側で変わっていなければ結果は変わらない。
changes() {
  diff_existing "$1" --raw --abbrev=40 | cut -d' ' -f2,4-
}

changed_paths() {
  diff_existing "$1" --name-only -z
}

# 小文字の a は、追加されたファイルを除く。改名を検出させないので、移動した元のファイルは削除として残る。
diff_existing() {
  local sha=$1
  shift
  git diff --no-renames --diff-filter=a "$@" "$BASE...$sha" -- "$ACCEPTANCE_DIR"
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
