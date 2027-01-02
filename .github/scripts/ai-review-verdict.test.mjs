// 本物の git リポジトリと偽物の `gh` で、AI の判定に、リンクした Issue の編集を重ねた結果を確かめる。
// 実行: node --test .github/scripts/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('ai-review-verdict.mjs', import.meta.url));
const ACCEPTANCE = 'apps/e2e/tests/acceptance/a.spec.ts';
const PR_CREATED = '2027-01-02T00:00:00Z';
const BEFORE = '2027-01-01T00:00:00Z';
const AFTER = '2027-01-03T00:00:00Z';
const EDITED = ['PR を作った後に Issue #3 の本文が編集されている'];

const root = mkdtempSync(join(tmpdir(), 'ai-review-verdict-'));
after(() => rmSync(root, { recursive: true }));

test('編集されていない Issue と、PR を作る前に編集された Issue なら、AI の判定のまま', () => {
  assert.deepEqual(judge({ issues: { 3: null } }), []);
  assert.deepEqual(judge({ issues: { 3: BEFORE } }), []);
});

test('PR を作った後に編集された Issue があれば、人に渡す', () => {
  assert.deepEqual(judge({ issues: { 3: AFTER } }), EDITED);
});

test('Refs でリンクした Issue も見る', () => {
  const issues = { 3: AFTER, 4: null };
  for (const link of ['#3', '#4, #3', '#4 #3', '#4 と #3', 'https://github.com/o/r/issues/3']) {
    assert.deepEqual(judge({ body: `Refs ${link}`, closing: [], issues }), EDITED, link);
  }
});

test('本文で触れただけの番号と、PR へのリンクは見ない', () => {
  assert.deepEqual(judge({ body: '#3 と同じ', closing: [], issues: { 3: AFTER } }), []);
  assert.deepEqual(judge({ body: 'Refs #8', closing: [], issues: { 8: 'PR' } }), []);
});

test('受け入れテストを変えない PR では、Issue の編集を見ない', () => {
  assert.deepEqual(judge({ path: 'apps/a/x.ts', issues: { 3: AFTER } }), []);
});

test('受け入れテストを外へ移す PR でも、Issue の編集を見る', () => {
  assert.deepEqual(judge({ path: ACCEPTANCE, moveOut: true, issues: { 3: AFTER } }), EDITED);
});

test('AI が挙げた理由に、Issue の編集を足す', () => {
  const answer = { verdict: 'needs-human', reasons: ['欠陥がある'] };
  assert.deepEqual(judge({ answer, issues: { 3: AFTER } }), ['欠陥がある', ...EDITED]);
});

test('Issue を取得できなければ、判定を出さずに失敗する', () => {
  assert.throws(() => judge({ body: 'Refs #9', closing: [], issues: {} }));
});

/** 判定のスクリプトを流し、人に渡す理由を返す。 */
function judge({
  path = ACCEPTANCE,
  moveOut = false,
  body = 'Closes #3',
  closing = [3],
  issues,
  answer = { verdict: 'pass', reasons: [] },
}) {
  const dir = mkdtempSync(join(root, 'case-'));
  const repo = join(dir, 'repo');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  const write = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
  };

  mkdirSync(repo);
  git('init', '-q');
  write('README.md', 'x\n');
  if (moveOut) write(path, 'test\n');
  commit();
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (moveOut) {
    mkdirSync(join(repo, 'apps/other'), { recursive: true });
    git('mv', path, 'apps/other/a.ts');
  } else {
    write(path, 'test\n');
  }
  commit();
  const head = git('rev-parse', 'HEAD').toString().trim();
  // レビューの作業場所は main を取り出しているので、PR の先頭は HEAD ではない。
  git('checkout', '-q', '--detach', 'origin/main');
  // 差分を読んだかの判定に掛からないように、読む行の無い差分を置く。
  write('.ai-review/index.txt', 'part-01.diff\n');

  const execution = join(dir, 'execution.json');
  writeFileSync(execution, '[]');
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ body, closing, issues }));
  const gh = join(dir, 'gh');
  writeFileSync(gh, FAKE_GH);
  chmodSync(gh, 0o755);

  const output = execFileSync(process.execPath, [SCRIPT], {
    cwd: repo,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      REPO: 'o/r',
      PR_NUMBER: '7',
      REVIEW_OUTCOME: 'success',
      REVIEW_BASE: 'main',
      HEAD_SHA: head,
      DEFAULT_BRANCH: 'main',
      EXECUTION_FILE: execution,
      STRUCTURED_OUTPUT: JSON.stringify(answer),
    },
  });
  const { verdict, reasons } = JSON.parse(output);
  assert.equal(verdict, reasons.length === 0 ? 'pass' : 'needs-human');
  return reasons;
}

const FAKE_GH = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const state = JSON.parse(readFileSync(join(__dirname, 'state.json'), 'utf8'));
const { query, variables } = JSON.parse(readFileSync(0, 'utf8'));
const toIssue = (number) => {
  if (!(number in state.issues)) process.exit(1);
  const edited = state.issues[number];
  return edited === 'PR' ? {} : { number, lastEditedAt: edited };
};
const repository = query.includes('issueOrPullRequest')
  ? { issueOrPullRequest: toIssue(variables.number) }
  : {
      pullRequest: {
        createdAt: '${PR_CREATED}',
        body: state.body,
        closingIssuesReferences: { nodes: state.closing.map(toIssue) },
      },
    };
console.log(JSON.stringify({ data: { repository } }));
`;
