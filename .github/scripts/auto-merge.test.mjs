// `gh` を偽物に差し替え、PR の状態ごとに、決めた結果と GitHub への書き込みを確かめる。
// 実行: node --test .github/scripts/*.test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('auto-merge.mjs', import.meta.url));
const BOT = 'github-actions[bot]';
const RUN_URL = 'https://github.com/o/r/actions/runs/5';

const MERGE = [
  'PUT pulls/7/merge',
  'POST actions/workflows/ci.yml/dispatches',
  'PATCH issues/3',
  'DELETE git/refs/heads/fix/x',
];
const REVIEW = ['POST actions/workflows/ai-review.yml/dispatches', 'POST statuses/abc'];
const HAND_OVER = ['POST issues/7/comments', 'POST labels', 'POST issues/7/labels'];
const UNLABEL = ['DELETE issues/7/labels/needs-human', 'PATCH issues/comments/2'];

const accepted = status('acceptance-tests', 'success');
const passed = status('ai-review', 'success');

const root = mkdtempSync(join(tmpdir(), 'auto-merge-'));
after(() => rmSync(root, { recursive: true }));

describe('マージする', { concurrency: 4 }, () => {
  check('条件がそろった', {}, 'merge', MERGE);
  check('AUTO_MERGE が無ければ、決めるだけで何も変えない', { enabled: false }, 'merge', []);
  check('文書とコードの変更', { files: ['docs/a.md', 'apps/a/x.ts'] }, 'merge', MERGE);
  check(
    '変更の要求の後に承認された',
    { reviews: ['CHANGES_REQUESTED', 'APPROVED'] },
    'merge',
    MERGE,
  );
  check(
    '閉じる Issue は、開いているこのリポジトリのものだけ',
    {
      linkedIssues: [
        linkedIssue(4, { state: 'CLOSED' }),
        linkedIssue(5, { repository: { nameWithOwner: 'x/other' } }),
      ],
    },
    'merge',
    MERGE.filter((call) => call !== 'PATCH issues/3'),
  );
  check(
    'ほかの PR の base になっているブランチは消さない',
    { dependents: [{ number: 8 }] },
    'merge',
    MERGE.filter((call) => !call.startsWith('DELETE')),
  );
  check(
    '同じブランチから出したほかの PR が開いていれば、ブランチは消さない',
    { siblings: [{ number: 8 }] },
    'merge',
    MERGE.filter((call) => !call.startsWith('DELETE')),
  );
  check(
    '記号を含む名前のブランチは、エスケープして消す',
    { pr: { head: { ref: 'fix/x#2', sha: 'abc', repo: { full_name: 'o/r' } } } },
    'merge',
    [...MERGE.slice(0, -1), 'DELETE git/refs/heads/fix/x%232'],
  );
  check('衝突の確認が途中で終わる', { mergeable: [null, null, true] }, 'merge', MERGE);
  check('ジョブが付けた needs-human は、理由が無くなれば外す', { labeledBy: BOT }, 'merge', [
    ...UNLABEL,
    ...MERGE,
  ]);
});

describe('待つ', { concurrency: 4 }, () => {
  check('draft', { pr: { draft: true } }, 'wait', []);
  check('base が main ではない', { pr: { base: { ref: 'feat/x' } } }, 'wait', []);
  check('ci-gate が失敗', { checks: [ciGate('failure')] }, 'wait', []);
  check('ci-gate が無い', { checks: [] }, 'wait', []);
  check(
    'ci-gate が成功の後に再実行中',
    { checks: [ciGate('success', 1), ciGate(null, 2)] },
    'wait',
    [],
  );
  check('別の App が書いた ci-gate', { checks: [ciGate('success', 1, 'other')] }, 'wait', []);
  check('AI レビュー中', { statuses: [reviewing(), accepted] }, 'wait', []);
  check(
    '受け入れテストの承認待ち',
    { statuses: [passed, status('acceptance-tests', 'pending')] },
    'wait',
    [],
  );
  check(
    '手元の token で書いた承認は無視する',
    { statuses: [passed, status('acceptance-tests', 'success', { login: 'u' })] },
    'wait',
    [],
  );
  check('人が needs-human を付けた', { labeledBy: 'human' }, 'wait', []);
  check('main と衝突', { mergeable: [false] }, 'wait', []);
  check('衝突の確認が終わらない', { mergeable: [null] }, 'wait', []);
});

describe('AI レビューをやり直す', { concurrency: 4 }, () => {
  check('今の commit に判定が無い', { statuses: [accepted] }, 'review', REVIEW);
  check(
    '手元の token で書いた pass は無視する',
    { statuses: [status('ai-review', 'success', { login: 'u' }), accepted] },
    'review',
    REVIEW,
  );
  check(
    'ジョブが needs-human を付けた後に push された',
    { labeledBy: BOT, statuses: [accepted] },
    'review',
    [...UNLABEL, ...REVIEW],
  );
  check(
    '上限の回数に、ほかの PR のレビューを含めない',
    { statuses: [accepted], reviewRuns: [...reviewRuns(7, 4), ...reviewRuns(70, 9)] },
    'review',
    REVIEW,
  );
});

describe('人に渡す', { concurrency: 4 }, () => {
  check(
    '既に渡してあれば、最後のコメントを書き換えるだけにする',
    { labeledBy: BOT, statuses: [status('ai-review', 'failure'), accepted] },
    'human',
    ['PATCH issues/comments/2'],
  );
  check(
    'AI の判定が needs-human',
    { statuses: [status('ai-review', 'failure'), accepted] },
    'human',
    HAND_OVER,
  );
  check(
    'レビューが判定を残さずに終わった',
    { statuses: [reviewing(), accepted], runStatus: 'completed' },
    'human',
    HAND_OVER,
  );
  check(
    '自動の再レビューが上限に達した',
    { statuses: [accepted], reviewRuns: reviewRuns(7, 5) },
    'human',
    HAND_OVER,
  );
  check(
    'fork',
    { pr: { head: { ref: 'fix/x', sha: 'abc', repo: { full_name: 'x/r' } } } },
    'human',
    HAND_OVER,
  );
  check(
    '消された fork',
    { pr: { head: { ref: 'fix/x', sha: 'abc', repo: null } } },
    'human',
    HAND_OVER,
  );
  check('作成者に書き込み権限が無い', { permission: 'read' }, 'human', HAND_OVER);
  check(
    '人が変更を求めた後にコメントした',
    { reviews: ['CHANGES_REQUESTED', 'COMMENTED'] },
    'human',
    HAND_OVER,
  );
  check('文書だけの変更', { files: ['docs/a.md', 'README.md'] }, 'human', HAND_OVER);
  check('ファイルをすべて取得できない', { pr: { changed_files: 9 } }, 'human', HAND_OVER);
  check(
    '対象外の領域から外へ移した',
    { files: [{ filename: 'apps/a/y.ts', previous_filename: 'apps/iac/src/y.ts' }] },
    'human',
    HAND_OVER,
  );
  for (const path of [
    'packages/backend-auth/src/route.ts',
    'apps/backend/src/middleware/auth.ts',
    'apps/backend/src/authorization.ts',
    'apps/frontend/src/features/auth/index.ts',
    'apps/frontend/src/entities/session/api/queries.ts',
    'packages/db/src/schema.ts',
    'packages/db/src/migration/ddl/1.sql',
    'apps/iac/src/x.ts',
    '.github/workflows/ci.yml',
    'vite.config.ts',
    'packages/db/vite.config.ts',
    'apps/e2e/playwright.config.ts',
    'apps/e2e/global-setup.ts',
    'packages/db/src/seed.ts',
    'apps/frontend/steiger.config.mjs',
    '.claude/settings.json',
    '.claude/hooks/a.sh',
    '.claude/skills/a/SKILL.md',
    'apps/frontend/.claude/skills/a/SKILL.md',
    'apps/e2e/CLAUDE.md',
    '.mcp.json',
    'apps/backend/package.json',
    'pnpm-lock.yaml',
    '.npmrc',
  ]) {
    check(`対象外の領域: ${path}`, { files: ['apps/a/x.ts', path] }, 'human', HAND_OVER);
  }
});

describe('マージの直前に、受け入れテストの承認を判定し直す', { concurrency: 4 }, () => {
  const files = ['apps/a/x.ts', 'apps/e2e/tests/acceptance/a.spec.ts'];
  check('承認が要らないままならマージする', { files }, 'merge', ['判定し直す 7', ...MERGE]);
  check('承認が要るようになっていれば、マージしない', { files, rejudged: 'pending' }, 'merge', [
    '判定し直す 7',
  ]);
  check('試運転では判定し直さない', { files, enabled: false }, 'merge', []);

  test('判定し直せなければ、マージしない', async () => {
    const { stdout, calls } = await run({ files, rejudged: 'error' });
    assert.match(stdout, /\*\*失敗\*\*/u);
    assert.deepEqual(calls, ['判定し直す 7']);
  });
});

test('判定の後に push されていればマージに失敗し、main の CI も起動しない', async () => {
  const { stdout, code, calls } = await run({ mergeConflict: true });
  assert.match(stdout, /\*\*失敗\*\*/u);
  assert.equal(code, 1);
  assert.deepEqual(calls, ['PUT pulls/7/merge']);
});

function check(name, state, action, expectedCalls) {
  test(name, async () => {
    const { stdout, calls } = await run(state);
    assert.match(stdout, new RegExp(`- #7: \\*\\*${action}\\*\\*`, 'u'));
    assert.deepEqual(calls, expectedCalls);
  });
}

function run(state) {
  const dir = mkdtempSync(join(root, 'case-'));
  const log = join(dir, 'log');
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(toResponses(state)));
  writeFileSync(
    join(dir, 'gh'),
    `#!${process.execPath}\n(${String(fakeGh)})(${JSON.stringify(dir)})`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  // 承認の判定は acceptance-approval.test.mjs で確かめるので、ここでは結果だけを差し替える。
  writeFileSync(
    join(dir, 'bash'),
    `#!${process.execPath}\n(${String(fakeBash)})(${JSON.stringify(dir)}, ${JSON.stringify(
      status('acceptance-tests', state.rejudged ?? 'success'),
    )})`,
  );
  chmodSync(join(dir, 'bash'), 0o755);
  const env = {
    ...process.env,
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    REPO: 'o/r',
    DEFAULT_BRANCH: 'main',
    AUTO_MERGE: state.enabled === false ? '' : 'true',
    MERGEABLE_RETRY_MS: '1',
  };
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], { env }, (error, stdout) => {
      const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
      resolve({ stdout, code: error?.code ?? 0, calls });
    });
  });
}

/** 何も指定しなければ、条件がすべてそろった PR になる。 */
function toResponses(state) {
  const files = (state.files ?? ['apps/a/x.ts']).map((file) =>
    typeof file === 'string' ? { filename: file } : file,
  );
  const labels = state.labeledBy ? [{ name: 'needs-human' }] : [];
  const pr = {
    draft: false,
    created_at: '2026-01-01T00:00:00Z',
    base: { ref: 'main' },
    head: { ref: 'fix/x', sha: 'abc', repo: { full_name: 'o/r' } },
    user: { login: 'u' },
    changed_files: files.length,
    labels,
    ...state.pr,
  };
  return {
    mergeConflict: state.mergeConflict ?? false,
    get: {
      pulls: [[{ number: 7 }]],
      'pulls?base': [state.dependents ?? []],
      'pulls?head': [state.siblings ?? []],
      graphql: [
        {
          data: {
            repository: {
              pullRequest: {
                closingIssuesReferences: { nodes: state.linkedIssues ?? [linkedIssue(3)] },
              },
            },
          },
        },
      ],
      // 呼ばれるたびに次の応答を返す（最後の応答は繰り返す）。
      'pulls/7': (state.mergeable ?? [true]).map((mergeable) => ({ ...pr, mergeable })),
      'pulls/7/files': [files],
      'pulls/7/reviews': [
        (state.reviews ?? []).map((name) => ({ state: name, user: { login: 'h' } })),
      ],
      'commits/abc/statuses': [state.statuses ?? [passed, accepted]],
      'commits/abc/check-runs': [{ check_runs: state.checks ?? [ciGate('success')] }],
      'collaborators/u/permission': [{ permission: state.permission ?? 'write' }],
      'issues/7/events': [
        labels.map((label) => ({ event: 'labeled', label, actor: { login: state.labeledBy } })),
      ],
      'issues/7/comments': [labels.length > 0 ? [handOverComment(1), handOverComment(2)] : []],
      'actions/runs/5': [{ status: state.runStatus ?? 'in_progress' }],
      'actions/workflows/ai-review.yml/runs': [{ workflow_runs: state.reviewRuns ?? [] }],
    },
  };
}

/** 文字列にして別のプロセスで動かすので、外の変数は使えない。 */
function fakeBash(dir, judged) {
  const fs = require('node:fs');
  fs.appendFileSync(`${dir}/log`, `判定し直す ${process.env.PR_NUMBER}\n`);
  if (judged.state === 'error') process.exit(1);
  const responses = JSON.parse(fs.readFileSync(`${dir}/responses.json`, 'utf8'));
  responses.get['commits/abc/statuses'][0].unshift(judged);
  fs.writeFileSync(`${dir}/responses.json`, JSON.stringify(responses));
}

/** 文字列にして別のプロセスで動かすので、外の変数は使えない。 */
function fakeGh(dir) {
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
  const [endpoint, query = ''] = args
    .find((arg) => arg === 'graphql' || arg.startsWith('repos/o/r/'))
    .replace('repos/o/r/', '')
    .split('?');
  const filter = /\b(base|head)=/.exec(query)?.[1];
  const path = filter ? `${endpoint}?${filter}` : endpoint;
  const responses = JSON.parse(fs.readFileSync(`${dir}/responses.json`, 'utf8'));
  if (method !== 'GET' && path !== 'graphql') {
    fs.appendFileSync(`${dir}/log`, `${method} ${path}\n`);
    if (method === 'PUT' && responses.mergeConflict) {
      console.error('gh: Head branch was modified (HTTP 409)');
      process.exit(1);
    }
    console.log(JSON.stringify({ html_url: 'https://github.com/o/r/actions/runs/99' }));
    return;
  }
  const queue = responses.get[path];
  if (!queue) throw new Error(`用意していない API: ${path}`);
  const response = queue.length > 1 ? queue.shift() : queue[0];
  fs.writeFileSync(`${dir}/responses.json`, JSON.stringify(responses));
  console.log(JSON.stringify(args.includes('--slurp') ? [response] : response));
}

function linkedIssue(number, overrides = {}) {
  return { number, state: 'OPEN', repository: { nameWithOwner: 'o/r' }, ...overrides };
}

function handOverComment(id) {
  return { id, user: { login: BOT }, body: '<!-- auto-merge -->\n前の理由' };
}

function status(context, state, { login = BOT, url = null } = {}) {
  return { context, state, description: '理由', creator: { login }, target_url: url };
}

function reviewing() {
  return status('ai-review', 'pending', { url: RUN_URL });
}

function ciGate(conclusion, id = 1, slug = 'github-actions') {
  return { id, conclusion, status: conclusion ? 'completed' : 'in_progress', app: { slug } };
}

function reviewRuns(number, count) {
  return Array.from({ length: count }, () => ({ display_title: `AI review #${number}` }));
}
