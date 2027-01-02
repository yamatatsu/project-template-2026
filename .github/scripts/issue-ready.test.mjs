// 偽物の `gh` で、着手の対象かの判定と、本文の編集による `ready` の取り消しを確かめる。
// 実行: node --test .github/scripts/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('issue-ready.mjs', import.meta.url));
const BEFORE = '2027-01-01T00:00:00Z';
const APPROVED = '2027-01-02T00:00:00Z';
const AFTER = '2027-01-03T00:00:00Z';

const root = mkdtempSync(join(tmpdir(), 'issue-ready-'));
after(() => rmSync(root, { recursive: true }));

test('了承済みで、依存先がすべて閉じていれば、着手の対象になる', () => {
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ blockers: ['closed', 'closed'] }), []);
});

test('依存先に open の Issue があれば、ready が付いていても対象にならない', () => {
  assert.deepEqual(check({ blockers: ['closed', 'open'] }), [
    '依存先が閉じていない（https://github.com/o/r/issues/102）',
  ]);
});

test('ready が無ければ、対象にならない', () => {
  assert.deepEqual(check({ labels: ['bug'] }), ['人が了承していない（ラベル ready が無い）']);
});

test('作業中・人の判断待ち・閉じた Issue・PR は、対象にならない', () => {
  assert.deepEqual(check({ labels: ['ready', 'in-progress'] }), [
    'ラベル in-progress が付いている',
  ]);
  assert.deepEqual(check({ labels: ['ready', 'needs-decision'] }), [
    'ラベル needs-decision が付いている',
  ]);
  assert.deepEqual(check({ state: 'closed' }), ['閉じている']);
  assert.deepEqual(check({ isPr: true }), ['Issue ではなく PR']);
});

test('了承の後に本文が編集されていれば、ready が残っていても対象にならない', () => {
  assert.deepEqual(check({ edited: AFTER }), ['了承の後に本文が編集されている']);
  assert.deepEqual(check({ edited: BEFORE }), []);
});

test('依存先を取得できなければ、対象と答えずに失敗する', () => {
  assert.throws(() => check({ blockers: null }));
});

test('了承の後に本文が編集されたら、ready を外して理由をコメントする', () => {
  const writes = revoke({}, AFTER);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].call, 'DELETE repos/o/r/issues/7/labels/ready');
  assert.equal(writes[1].call, 'POST repos/o/r/issues/7/comments');
  assert.match(writes[1].body.body, /本文が編集された/u);
});

test('コメントに一度失敗しても、試し直して理由を残す', () => {
  const calls = revoke({ failingComments: 1 }, AFTER).map(({ call }) => call);
  assert.deepEqual(calls, [
    'DELETE repos/o/r/issues/7/labels/ready',
    'POST repos/o/r/issues/7/comments',
  ]);
});

test('コメントに失敗し続けたら、run を失敗させる', () => {
  assert.throws(() => revoke({ failingComments: 9 }, AFTER));
});

test('編集と同じ秒に付いた ready も外す', () => {
  assert.equal(revoke({}, APPROVED).length, 2);
});

test('編集の後に人が付け直していれば、外さない', () => {
  assert.deepEqual(revoke({}, BEFORE), []);
  assert.deepEqual(revoke({ approvals: [BEFORE, AFTER] }, APPROVED), []);
});

test('ready が無ければ、編集されても何もしない', () => {
  assert.deepEqual(revoke({ labels: ['in-progress'] }, AFTER), []);
});

/** 着手の対象にならない理由を返す。 */
function check(issue) {
  const { output, writes } = run('check', issue);
  const { startable, reasons } = JSON.parse(output);
  assert.equal(startable, reasons.length === 0);
  assert.deepEqual(writes, []);
  return reasons;
}

/** 編集の時刻を渡して取り消しを流し、GitHub への書き込みを返す。 */
function revoke(issue, editedAt) {
  return run('revoke', issue, { EDITED_AT: editedAt }).writes;
}

function run(command, issue, env = {}) {
  const dir = mkdtempSync(join(root, 'case-'));
  const state = {
    state: 'open',
    labels: ['ready'],
    isPr: false,
    edited: null,
    approvals: [APPROVED],
    blockers: [],
    ...issue,
  };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  const gh = join(dir, 'gh');
  writeFileSync(gh, FAKE_GH);
  chmodSync(gh, 0o755);

  const output = execFileSync(process.execPath, [SCRIPT, command, '7'], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      REPO: 'o/r',
      COMMENT_RETRY_MS: '1',
      ...env,
    },
  });
  const log = join(dir, 'writes.jsonl');
  const writes = existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
  return { output, writes };
}

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const state = JSON.parse(readFileSync(join(__dirname, 'state.json'), 'utf8'));
const args = process.argv.slice(2);
const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
const path = args.find((arg) => arg === 'graphql' || arg.startsWith('repos/')).split('?')[0];
const input = readFileSync(0, 'utf8');
const reply = (value) => console.log(JSON.stringify(value));
const labeled = (name) => (created_at) => ({ event: 'labeled', label: { name }, created_at });

if (path === 'graphql') {
  reply({ data: { repository: { issue: { lastEditedAt: state.edited } } } });
} else if (path.endsWith('/comments') && state.failingComments > 0) {
  state.failingComments -= 1;
  writeFileSync(join(__dirname, 'state.json'), JSON.stringify(state));
  process.exit(1);
} else if (method !== 'GET') {
  const write = { call: method + ' ' + path, body: input ? JSON.parse(input) : null };
  appendFileSync(join(__dirname, 'writes.jsonl'), JSON.stringify(write) + '\\n');
} else if (path === 'repos/o/r/issues/7') {
  reply({
    state: state.state,
    labels: state.labels.map((name) => ({ name })),
    ...(state.isPr ? { pull_request: {} } : {}),
  });
} else if (path === 'repos/o/r/issues/7/events') {
  // 別のラベルが後から付いても、了承の時刻と取り違えないことを見る。
  reply([state.approvals.map(labeled('ready')), [labeled('bug')('2027-01-09T00:00:00Z')]]);
} else if (path === 'repos/o/r/issues/7/dependencies/blocked_by' && state.blockers) {
  reply([
    state.blockers.map((value, i) => ({
      state: value,
      html_url: 'https://github.com/o/r/issues/' + (101 + i),
    })),
  ]);
} else {
  process.exit(1);
}
`;
