// 本物の git リポジトリと偽物の `gh` で、承認の状態に応じた status・コメント・ラベルの変化を確かめる。
// 実行: node --test .github/scripts/*.test.mjs（jq が要る）
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('acceptance-approval.sh', import.meta.url));
// main に最初からあるテスト。
const SPEC = 'apps/e2e/tests/acceptance/existing.spec.ts';
const NEW_SPEC = 'apps/e2e/tests/acceptance/new.spec.ts';
const OTHER_SPEC = 'apps/e2e/tests/acceptance/other.spec.ts';
const BASE_CONTENT = 'base\n';
const NOTIFY = ['新しいコメント', 'ラベルを付ける'];

const root = mkdtempSync(join(tmpdir(), 'acceptance-approval-'));
after(() => rmSync(root, { recursive: true }));

test('受け入れテストを変えない PR には、コメントもラベルも付けない', () => {
  const pr = createPr();
  pr.push('src/a.ts', '1');
  assert.deepEqual(pr.run('check'), []);
  assert.equal(pr.result(), 'success');
});

test('新しいファイルを足すだけの PR には、承認を求めない', () => {
  const pr = createPr();
  pr.push(NEW_SPEC, '1');
  assert.deepEqual(pr.run('check'), []);
  assert.equal(pr.result(), 'success');

  pr.push(NEW_SPEC, '2');
  assert.deepEqual(pr.run('check'), []);
  assert.equal(pr.result(), 'success');
});

test('既存のファイルへの行の追加・削除・改名には、承認を求める', () => {
  const changes = [
    (pr) => pr.push(SPEC, `${BASE_CONTENT}test.skip();\n`),
    (pr) => pr.remove(SPEC),
    (pr) => pr.move(SPEC, NEW_SPEC),
    (pr) => pr.move(SPEC, 'apps/e2e/tests/moved.spec.ts'),
  ];
  for (const change of changes) {
    const pr = createPr();
    change(pr);
    assert.deepEqual(pr.run('check'), NOTIFY);
    assert.equal(pr.result(), 'pending');
  }
});

test('新しいファイルと既存のファイルの変更が混ざれば、既存の分だけを承認の対象にする', () => {
  const pr = createPr();
  pr.push(NEW_SPEC, 'new-1');
  pr.push(SPEC, 'changed-1');
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.match(pr.lastComment(), /changed-1/u);
  assert.doesNotMatch(pr.lastComment(), /new-1/u);

  pr.run('approve');
  pr.push(NEW_SPEC, 'new-2');
  pr.run('check');
  assert.equal(pr.result(), 'success');

  pr.push(SPEC, 'changed-2');
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.match(pr.lastComment(), /-changed-1[^]*\+changed-2/u);
  assert.doesNotMatch(pr.lastComment(), /new-2/u);
});

test('足したファイルが先に main へ入っていれば、その後の変更には承認を求める', () => {
  const pr = createPr();
  pr.push(NEW_SPEC, '1');
  const parent = pr.head();
  pr.push(NEW_SPEC, '2');
  assert.deepEqual(pr.run('check'), []);

  pr.mergeToMain(parent);
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.equal(pr.result(), 'pending');
});

test('承認した後に、足したファイルが先に main へ入ったら、まだ見せていない差分も見せる', () => {
  const pr = createPr();
  pr.push(NEW_SPEC, 'new-1');
  const parent = pr.head();
  pr.push(NEW_SPEC, 'new-2');
  pr.push(SPEC, 'changed-1');
  pr.run('check');
  assert.doesNotMatch(pr.lastComment(), /new-2/u);
  pr.run('approve');
  pr.run('check');
  assert.equal(pr.result(), 'success');

  pr.mergeToMain(parent);
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.match(pr.lastComment(), /-new-1[^]*\+new-2/u);
  assert.match(pr.lastComment(), /\+changed-1/u);

  pr.run('approve');
  pr.run('check');
  assert.equal(pr.result(), 'success');
});

test('承認した後に一部のファイルを元へ戻したら、その差分も見せる', () => {
  const pr = createPr();
  pr.push(SPEC, 'changed-1');
  pr.push(OTHER_SPEC, 'changed-other');
  pr.run('approve');
  pr.push(OTHER_SPEC, BASE_CONTENT);
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.match(pr.lastComment(), /-changed-other/u);
});

test('承認待ちになると通知し、待っている間の push ではコメントを書き換えるだけにする', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.equal(pr.result(), 'pending');

  pr.push(SPEC, '2');
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える']);
  assert.equal(pr.result(), 'pending');
});

test('承認するとラベルを外し、その後テストが変わればもう一度通知する', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  pr.run('approve');
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える', 'ラベルを外す']);
  assert.equal(pr.result(), 'success');

  pr.push('src/a.ts', '1');
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える']);
  assert.equal(pr.result(), 'success');

  pr.push(SPEC, '2');
  assert.deepEqual(pr.run('check'), NOTIFY);
  assert.equal(pr.result(), 'pending');

  pr.run('approve');
  assert.deepEqual(pr.run('check'), ['コメント 2 を書き換える', 'ラベルを外す']);
});

test('テストの変更が無くなれば、ラベルを外す', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  pr.push(SPEC, BASE_CONTENT);
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える', 'ラベルを外す']);
  assert.equal(pr.result(), 'success');
});

test('承認した commit の後に実装だけが push されていれば、新しい head も承認済みにする', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  const approved = pr.head();
  pr.push('src/a.ts', '1');
  pr.run('approve', approved);
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える', 'ラベルを外す']);
  assert.equal(pr.result(), 'success');
});

test('承認した commit の後にテストが push されていれば、承認待ちのままにする', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  const approved = pr.head();
  pr.push(SPEC, '2');
  pr.run('approve', approved);
  assert.deepEqual(pr.run('check'), ['コメント 1 を書き換える']);
  assert.equal(pr.result(), 'pending');
  assert.deepEqual(pr.labels(), ['needs-approval']);
});

test('承認では記録だけを残し、status・コメント・ラベルは判定に任せる', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  assert.deepEqual(pr.run('approve'), []);
  assert.equal(pr.result(), 'pending');
});

test('読み取れない commit の指定では承認しない', () => {
  const pr = createPr();
  pr.push(SPEC, '1');
  pr.run('check');
  assert.deepEqual(pr.run('approve', `\`${pr.head()}\``), ['新しいコメント']);
  assert.equal(pr.result(), 'pending');
});

function createPr() {
  const dir = mkdtempSync(join(root, 'case-'));
  const origin = join(dir, 'origin');
  const clone = join(dir, 'clone');
  const statePath = join(dir, 'state.json');
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const writeState = (state) => writeFileSync(statePath, JSON.stringify(state));

  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  for (const path of [SPEC, OTHER_SPEC]) {
    mkdirSync(dirname(join(origin, path)), { recursive: true });
    writeFileSync(join(origin, path), BASE_CONTENT);
  }
  git(origin, 'add', '-A');
  git(origin, 'commit', '-q', '-m', 'base');
  git(dir, 'clone', '-q', origin, clone);
  git(origin, 'checkout', '-q', '-b', 'pr');
  writeState({ statuses: {}, comments: [], labels: [], repoLabels: [], events: [], head: '' });
  writeFileSync(
    join(dir, 'gh'),
    `#!${process.execPath}\n(${String(fakeGh)})(${JSON.stringify(statePath)})`,
  );
  chmodSync(join(dir, 'gh'), 0o755);

  const head = () => git(origin, 'rev-parse', 'pr');
  const commit = () => {
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'change');
    git(origin, 'update-ref', 'refs/pull/1/head', 'pr');
  };
  return {
    head,
    push(path, content) {
      mkdirSync(dirname(join(origin, path)), { recursive: true });
      writeFileSync(join(origin, path), content);
      commit();
    },
    remove(path) {
      rmSync(join(origin, path));
      commit();
    },
    move(from, to) {
      git(origin, 'mv', from, to);
      commit();
    },
    mergeToMain: (sha) => git(origin, 'branch', '-f', 'main', sha),
    /** スクリプトを動かし、コメントとラベルに起きたことを返す。 */
    run(mode, sha = '') {
      writeState({ ...readState(), events: [], head: head() });
      spawnSync('bash', [SCRIPT, mode, sha], {
        cwd: clone,
        env: {
          ...process.env,
          PATH: `${dir}${delimiter}${process.env.PATH}`,
          REPO: 'o/r',
          PR_NUMBER: '1',
          DEFAULT_BRANCH: 'main',
        },
      });
      return readState().events;
    },
    result: () =>
      readState().statuses[head()]?.findLast((status) => status.context === 'acceptance-tests')
        ?.state,
    lastComment: () => readState().comments.at(-1).body,
    labels: () => readState().labels.map((label) => label.name),
  };
}

function git(cwd, ...args) {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' }).trim();
}

/** 文字列にして別のプロセスで動かすので、外の変数は使えない。 */
function fakeGh(statePath) {
  const fs = require('node:fs');
  const { execFileSync: exec } = require('node:child_process');
  const args = process.argv.slice(2);
  const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
  const path = args.find((arg) => arg.startsWith('repos/o/r/')).slice('repos/o/r/'.length);
  const fields = Object.fromEntries(
    args.flatMap((arg, i) =>
      args[i - 1] === '-f' ? [[arg.split('=')[0], arg.slice(arg.indexOf('=') + 1)]] : [],
    ),
  );
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const user = { login: 'github-actions[bot]' };
  const id = path.split('/').at(-1);
  const routes = {
    'GET pulls/1': () => ({
      head: { sha: state.head },
      base: { ref: 'main' },
    }),
    'GET issues/1/labels': () => state.labels,
    'GET issues/1/comments': () => state.comments,
    'GET labels/needs-approval': () => state.repoLabels.find((name) => name === id),
    'POST labels': () => state.repoLabels.push(fields.name),
    'POST issues/1/labels': () => {
      if (!state.repoLabels.includes(fields['labels[]'])) return undefined;
      state.events.push('ラベルを付ける');
      return state.labels.push({ name: fields['labels[]'] });
    },
    'DELETE issues/1/labels/needs-approval': () => {
      state.events.push('ラベルを外す');
      state.labels = [];
      return {};
    },
    'POST issues/1/comments': () => {
      state.events.push('新しいコメント');
      return state.comments.push({ id: state.comments.length + 1, user, body: fields.body });
    },
    [`PATCH issues/comments/${id}`]: () => {
      state.events.push(`コメント ${id} を書き換える`);
      return {};
    },
    [`GET commits/${path.split('/')[1]}/statuses`]: () => state.statuses[path.split('/')[1]] ?? [],
    [`POST statuses/${id}`]: () => (state.statuses[id] ??= []).push({ ...fields, creator: user }),
  };
  const response = routes[`${method} ${path}`]?.();
  if (response === undefined) {
    console.error(`HTTP 404: ${method} ${path}`);
    process.exit(1);
  }
  fs.writeFileSync(statePath, JSON.stringify(state));
  const query = args.includes('-q') ? args[args.indexOf('-q') + 1] : undefined;
  if (query) process.stdout.write(exec('jq', ['-r', query], { input: JSON.stringify(response) }));
}
