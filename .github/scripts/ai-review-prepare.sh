#!/usr/bin/env bash
# AI レビューに読ませるものを、作業場所（main を取り出した場所）に用意する。PR のコードは実行しない。
#
#   pr-head/      PR の先頭のファイル
#   .ai-review/   差分と、変更前の画像
#
# PR のファイルを作業場所の直下に置かないのは、Claude Code が直下の設定・hook・指示を読み込むため
# （docs/adr/0025-ai-review-on-pull-request-target.md）。
#
# 必要な環境変数: HEAD_SHA（PR の先頭。取得済みであること）, BASE（base のブランチ名）
set -euo pipefail

PR_DIR=pr-head
REVIEW_DIR=.ai-review
MAX_PART_BYTES=40000

main() {
  RANGE="origin/$BASE...$HEAD_SHA"
  rm -rf "$REVIEW_DIR"
  mkdir -p "$REVIEW_DIR"
  checkout_pr
  disarm_instructions
  remove_base_code
  write_diff
  list_binaries
}

checkout_pr() {
  # シンボリックリンクをただのファイルとして置く。リンクのままだと、PR の外のファイルを読ませられる。
  git -c core.symlinks=false worktree add -q --force --detach "$PR_DIR" "$HEAD_SHA"
}

# Claude Code は、サブディレクトリのファイルを読むと、そこにある CLAUDE.md・rules・skill も指示として読み込む。
# PR が書いたものを指示にしないよう、名前を変えて、ただの文章として読めるようにする。
disarm_instructions() {
  local path target
  while IFS= read -r -d '' path; do
    case $path in
      */.claude) target="${path%/*}/dot-claude" ;;
      *) target="$path.txt" ;;
    esac
    if [ -e "$target" ]; then
      echo "::error::PR に $target があり、指示のファイルの名前を変えられない"
      exit 1
    fi
    mv "$path" "$target"
  done < <(find "$PR_DIR" -depth \( -name .claude -o -name CLAUDE.md -o -name CLAUDE.local.md -o -name AGENTS.md \) -print0)
}

# main のコードが残っていると、検索で PR のコードと取り違える。規約と設定だけを残す。
remove_base_code() {
  git ls-files -z -- . ':(exclude,glob)**/.claude/**' ':(exclude,glob)**/CLAUDE.md' ':(exclude).mcp.json' |
    xargs -0 rm -f
}

# コマンドの出力は長いと切り詰められ、大きな PR では差分の後ろが読まれないまま「指摘なし」になる。
# Read で確実に読み切れる大きさに、ファイルの境目で分けて渡す。
write_diff() {
  # `gh pr diff` は 300 ファイルを超える PR で失敗するので、手元の git で作る。
  git -c core.quotePath=false diff "$RANGE" |
    LC_ALL=C awk -v max="$MAX_PART_BYTES" -v dir="$REVIEW_DIR" '
      function flush_file() {
        if (path == "") return
        if (path ~ /(^|\/)pnpm-lock\.yaml$|\.gen\.ts$/) {
          printf "省略（自動生成） +%d -%d %s\n", added, removed, path > (dir "/index.txt")
        } else {
          if (part == 0 || (size > 0 && size + length(block) > max)) { part++; size = 0 }
          name = sprintf("part-%02d.diff", part)
          printf "%s", block > (dir "/" name)
          size += length(block)
          printf "%s +%d -%d %s\n", name, added, removed, path > (dir "/index.txt")
        }
      }
      /^diff --git / {
        flush_file()
        path = $0; sub(/^diff --git .* "?b\//, "", path); sub(/"$/, "", path)
        block = ""; added = 0; removed = 0; hunk = 0
      }
      /^@@ / { hunk = 1 }
      hunk && /^\+/ { added++ }
      hunk && /^-/ { removed++ }
      { block = block $0 "\n" }
      END { flush_file() }
    '
}

# 画像は差分に中身が出ないので、変更前のものを取り出して、変更後のものと見比べさせる。
# それ以外のバイナリは読ませようが無いので、人に渡すために控えておく。
list_binaries() {
  local path before merge_base
  merge_base=$(git merge-base "origin/$BASE" "$HEAD_SHA")
  git -c core.quotePath=false diff --no-renames --numstat "$RANGE" |
    awk -F '\t' '$1 == "-" { print $3 }' |
    while IFS= read -r path; do
      case $path in
        *.png | *.jpg | *.jpeg | *.gif | *.webp)
          before=$REVIEW_DIR/before/$path
          mkdir -p "$(dirname "$before")"
          if git show "$merge_base:$path" > "$before" 2>/dev/null; then
            echo "$before" >> "$REVIEW_DIR/images.txt"
          else
            rm "$before"
          fi
          if git cat-file -e "$HEAD_SHA:$path" 2>/dev/null; then
            echo "$PR_DIR/$path" | sed -E 's#/\.claude/#/dot-claude/#g' >> "$REVIEW_DIR/images.txt"
          fi
          ;;
        *) echo "$path" >> "$REVIEW_DIR/binaries.txt" ;;
      esac
    done
}

main
