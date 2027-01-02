// 実行: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('block-agent-ready-label.mjs', import.meta.url));

void test('ready を付けるコマンドを止める', () => {
  for (const command of [
    'gh issue edit 5 --add-label ready',
    'gh issue edit 5 --remove-label needs-decision --add-label="bug, Ready"',
    `gh issue edit 5 --add-label "bug","ready"`,
    `gh issue create -t t -l bug,'ready'`,
    "cd x && gh issue -R o/r edit 5 --add-label 'ready'",
    'gh pr edit 5 --add-label ready',
    'gh issue create --title t --body "a\nb" --label bug,ready',
    'gh issue new -t t -l ready',
    "gh api repos/o/r/issues/5/labels -f 'labels[]=ready'",
    'gh api repos/o/r/issues/5/labels -f labels[]=bug -f labels[]=ready',
    `gh api -X PATCH repos/o/r/issues/5 --input - <<< '{"labels":["bug","ready"]}'`,
    `echo '["ready"]' | gh api repos/o/r/issues/5/labels --input -`,
    "gh api graphql -f query='mutation { addLabelsToLabelable(input: {}) { clientMutationId } }'",
  ]) {
    assert.equal(decide(command), 'deny', command);
  }
});

void test('ほかのラベルの操作と、ready を読む・外すコマンドは止めない', () => {
  for (const command of [
    'gh issue edit 5 --remove-label ready --add-label in-progress',
    'gh issue edit 5 --add-label not-ready',
    'gh issue create --title "ready" --body "ready にする" --label bug',
    'gh issue list --label ready',
    "gh api 'repos/o/r/issues?labels=ready'",
    'gh api -X DELETE repos/o/r/issues/5/labels/ready',
    'gh pr ready 5',
    'gh label create ready --color 0E8A16',
    'git commit -m "ready --add-label ready"',
  ]) {
    assert.equal(decide(command), undefined, command);
  }
});

void test('入力を読めなくても、Bash を止めない', () => {
  assert.equal(run('壊れた入力'), '');
});

/** @param {string} command */
function decide(command) {
  const output = run(JSON.stringify({ tool_input: { command } }));
  return output === '' ? undefined : JSON.parse(output).hookSpecificOutput.permissionDecision;
}

/** @param {string} input */
function run(input) {
  return execFileSync(process.execPath, [HOOK], { encoding: 'utf8', input });
}
