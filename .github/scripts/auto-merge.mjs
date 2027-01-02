// 開いている PR ごとに、自動でマージするか・人に渡すか・待つかを決めて実行する。
//
// AUTO_MERGE が 'true' でなければ、決めた結果を出すだけで何も変えない（緊急停止と、有効にする前の試運転）。
// 根拠は docs/adr/0017-auto-merge-first.md・0018-auto-merge-exclusions.md・0019-merge-by-judging-job.md・
// 0023-approve-only-changed-acceptance-tests.md。
//
// 必要な環境変数: GH_TOKEN, REPO（owner/name）, DEFAULT_BRANCH, AUTO_MERGE
// 任意: MERGEABLE_RETRY_MS（テストで待ち時間を縮める）
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { REPO, DEFAULT_BRANCH, AUTO_MERGE } = process.env;
const BOT = 'github-actions[bot]';
const LABEL = 'needs-human';
const COMMENT_MARKER = '<!-- auto-merge -->';
const ACCEPTANCE_DIR = 'apps/e2e/tests/acceptance/';
const ACCEPTANCE_SCRIPT = fileURLToPath(new URL('acceptance-approval.sh', import.meta.url));
// 直しては再レビューを繰り返す PR に、費用をかけ続けないための上限。
const MAX_AUTO_REVIEWS = 5;
// GitHub が 1 つの PR について返すファイルの上限。超えると、残りに何があるか分からない。
const MAX_FILES = 3000;

// 人がマージする領域（ADR 0017 の決定 3・ADR 0018・ADR 0022）。
const HUMAN_AREAS = [
  {
    name: '認証・認可',
    pattern:
      /^packages\/backend-auth\/|^apps\/backend\/src\/(authorization\.ts$|middleware\/auth)|^apps\/frontend\/src\/(features\/auth|entities\/session)\//u,
  },
  { name: 'DB のスキーマとマイグレーション', pattern: /^packages\/db\/src\/(schema|migration)/u },
  { name: 'インフラ', pattern: /^apps\/iac\//u },
  {
    name: 'CI・検査の設定と前提',
    pattern:
      /^\.github\/|^\.vite-hooks\/|(^|\/)(vite\.config\.ts|tsconfig[^/]*\.json)$|^apps\/e2e\/(playwright\.config|global-setup)\.ts$|^packages\/db\/src\/seed\.ts$|^apps\/frontend\/steiger\.config\.mjs$|^docker(-compose\.yml$|\/)/u,
  },
  {
    name: 'エージェントへの指示',
    pattern: /(^|\/)\.claude\/|(^|\/)(CLAUDE|CLAUDE\.local|AGENTS)\.md$|^\.(mcp|claude)\.json$/u,
  },
  {
    name: '依存',
    pattern: /(^|\/)(package\.json|\.npmrc)$|^pnpm-(lock|workspace)\.yaml$/u,
  },
];
const DOCS = /^docs\/|\.md$/u;

async function main() {
  const enabled = AUTO_MERGE === 'true';
  console.log(`## 自動マージの判定${enabled ? '' : '（試運転: 何も変えない）'}\n`);
  let failed = false;
  for (const { number } of apiList(`repos/${REPO}/pulls?state=open&per_page=100`)) {
    // 1 つの PR の失敗で、残りの PR の判定を止めない。
    try {
      // 前の PR をマージすると次の PR の状態が変わるので、1 件ずつ順に見る。
      // oxlint-disable-next-line no-await-in-loop
      const pr = await loadPr(number);
      const decision = decide(pr);
      console.log(`- #${number}: **${decision.action}** ${decision.reasons.join(' / ')}`);
      if (enabled) act(pr, decision);
    } catch (error) {
      failed = true;
      console.log(`- #${number}: **失敗** ${firstLine(error)}`);
    }
  }
  if (failed) process.exitCode = 1;
}

/** merge: マージする / human: 人に渡す / review: AI レビューをやり直す / wait: 何もしない */
function decide(pr) {
  if (pr.draft) return wait('draft');
  if (pr.base !== DEFAULT_BRANCH) return wait(`base が ${DEFAULT_BRANCH} ではない`);
  if (pr.heldByHuman) return wait(`人が ${LABEL} を付けている`);
  if (pr.ciGate !== 'success') return wait(`ci-gate が成功していない（${pr.ciGate}）`);

  const reasons = findHumanReasons(pr);
  if (reasons.length > 0) return { action: 'human', reasons };

  if (pr.aiReview.state === 'pending') return wait('AI レビュー中');
  if (pr.aiReview.state === 'none') {
    return countAutoReviews(pr) < MAX_AUTO_REVIEWS
      ? { action: 'review', reasons: ['今の commit に AI レビューの判定が無い'] }
      : { action: 'human', reasons: [`自動の再レビューが ${MAX_AUTO_REVIEWS} 回に達した`] };
  }
  if (pr.aiReview.state !== 'success') {
    return { action: 'human', reasons: [`AI レビュー: ${pr.aiReview.description}`] };
  }
  if (pr.acceptance !== 'success') return wait(`受け入れテストの承認待ち（${pr.acceptance}）`);
  if (pr.mergeable === null) return wait('衝突が無いかを GitHub が確認中');
  if (!pr.mergeable) return wait('main と衝突している');
  return { action: 'merge', reasons: ['条件がそろった'] };
}

function wait(reason) {
  return { action: 'wait', reasons: [reason] };
}

/** AI の判定を待たずに、人に渡すと決まる理由。 */
function findHumanReasons(pr) {
  const reasons = [];
  if (pr.fork) reasons.push('fork からの PR');
  if (!pr.authorCanWrite) reasons.push('作成者に書き込み権限が無い');
  if (pr.changesRequested) reasons.push('人が変更を求めている');
  if (pr.files === null) return [...reasons, '変更されたファイルをすべて取得できない'];

  for (const { name, pattern } of HUMAN_AREAS) {
    const path = pr.files.find((file) => pattern.test(file));
    if (path) reasons.push(`${name}を変えている（${path}）`);
  }
  if (reasons.length === 0 && pr.files.every((file) => DOCS.test(file))) {
    reasons.push('文書だけの変更で、AI レビューの対象にならない');
  }
  return reasons;
}

function act(pr, { action, reasons }) {
  if (action === 'human') {
    // コメントの書き換えでは通知が届かないので、人の番になったときは新しく付ける。
    const isNew = !pr.labels.includes(LABEL);
    const writeComment = isNew ? createComment : updateComment;
    writeComment(
      pr.number,
      `**自動ではマージしない。** 人が確かめてマージする（\`/review-pr ${pr.number}\`）。\n\n${reasons.map((reason) => `- ${reason}`).join('\n')}`,
    );
    // コメントより先に付けると、コメントに失敗したとき、次の判定でも通知されない。
    if (isNew) addLabel(pr.number);
    return;
  }
  if (action === 'wait') return;

  // ここに来るのは、前に付けた needs-human の理由が無くなったとき（人が付けたものは wait になる）。
  if (pr.labels.includes(LABEL)) {
    api('DELETE', `repos/${REPO}/issues/${pr.number}/labels/${LABEL}`);
    updateComment(pr.number, '人に渡す理由が無くなったので、自動マージの判定に戻した。');
  }
  if (action === 'review') {
    const run = dispatch('ai-review.yml', { pr: String(pr.number) });
    // レビューのジョブが始まるまでの間に次の判定が動いても、二重に起動しないようにする。
    api('POST', `repos/${REPO}/statuses/${pr.sha}`, {
      context: 'ai-review',
      state: 'pending',
      description: 'レビューの開始待ち',
      target_url: run.html_url,
    });
  } else {
    if (!isStillAccepted(pr)) {
      console.log('  - マージしない: 今の main を基準に判定し直すと、受け入れテストの承認が要る');
      return;
    }
    // 判定した commit を指定する。判定の後に push されていれば 409 になり、マージされない。
    api('PUT', `repos/${REPO}/pulls/${pr.number}/merge`, { sha: pr.sha, merge_method: 'merge' });
    // GITHUB_TOKEN でのマージでは push の workflow が起動しないので、main の CI を自分で起動する。
    dispatch('ci.yml', {});
    closeLinkedIssues(pr.number);
    deleteBranch(pr.branch);
  }
}

/**
 * 受け入れテストの承認が要るかを、今の main を基準に判定し直す。PR を積み重ねていると、判定した時点では新しかった
 * ファイルが、先の PR のマージで main の既存のファイルになり、承認の要らない成功だけが残っていることがある。
 */
function isStillAccepted({ number, sha, files }) {
  if (!files.some((file) => file.startsWith(ACCEPTANCE_DIR))) return true;
  execFileSync('bash', [ACCEPTANCE_SCRIPT, 'check'], {
    encoding: 'utf8',
    env: { ...process.env, PR_NUMBER: String(number) },
  });
  return latestStatus(listStatuses(sha), 'acceptance-tests')?.state === 'success';
}

/** `Closes #<番号>` の Issue を閉じる。GITHUB_TOKEN でのマージでは GitHub が閉じない（ADR 0019 の追記）。 */
function closeLinkedIssues(number) {
  const [owner, name] = REPO.split('/');
  const { data } = api('POST', 'graphql', {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          closingIssuesReferences(first: 50) { nodes { number state repository { nameWithOwner } } }
        }
      }
    }`,
    variables: { owner, name, number },
  });
  for (const issue of data.repository.pullRequest.closingIssuesReferences.nodes) {
    if (issue.state !== 'OPEN' || issue.repository.nameWithOwner !== REPO) continue;
    api('PATCH', `repos/${REPO}/issues/${issue.number}`, {
      state: 'closed',
      state_reason: 'completed',
    });
  }
}

/** マージしたブランチを消す。リポジトリの「マージしたら自動で消す」設定も、GITHUB_TOKEN でのマージでは働かない。 */
function deleteBranch(branch) {
  // このブランチを base や head にしている PR が開いていると、消したときにその PR まで閉じるおそれがある。
  const [owner] = REPO.split('/');
  const isUsed = [
    `base=${encodeURIComponent(branch)}`,
    `head=${encodeURIComponent(`${owner}:${branch}`)}`,
  ].some((filter) => apiList(`repos/${REPO}/pulls?state=open&${filter}`).length > 0);
  if (isUsed) return;

  // `#` より後ろは URL として捨てられるので、エスケープしないと、名前の前半が同じ別のブランチを消す。
  const ref = branch.split('/').map(encodeURIComponent).join('/');
  api('DELETE', `repos/${REPO}/git/refs/heads/${ref}`);
}

async function loadPr(number) {
  const pr = await fetchPr(number);
  const sha = pr.head.sha;
  const statuses = listStatuses(sha);
  const labels = pr.labels.map((label) => label.name);
  return {
    number,
    sha,
    createdAt: pr.created_at,
    draft: pr.draft,
    base: pr.base.ref,
    branch: pr.head.ref,
    mergeable: pr.mergeable,
    fork: pr.head.repo?.full_name !== REPO,
    authorCanWrite: canWrite(pr.user.login),
    labels,
    heldByHuman: labels.includes(LABEL) && lastLabeledBy(number) !== BOT,
    changesRequested: hasChangesRequested(number),
    files: listFiles(number, pr.changed_files),
    ciGate: latestCiGate(sha),
    aiReview: toAiReview(latestStatus(statuses, 'ai-review')),
    acceptance: latestStatus(statuses, 'acceptance-tests')?.state ?? 'none',
  };
}

/** main が進むと mergeable は null に戻り、取得をきっかけに GitHub が計算し直す。終わりを知らせるイベントは無い。 */
async function fetchPr(number, retries = 4) {
  const pr = api('GET', `repos/${REPO}/pulls/${number}`);
  if (pr.mergeable !== null || pr.draft || retries === 0) return pr;
  await sleep(Number(process.env.MERGEABLE_RETRY_MS ?? 3000));
  return fetchPr(number, retries - 1);
}

function canWrite(login) {
  const { permission } = api('GET', `repos/${REPO}/collaborators/${login}/permission`);
  return permission === 'admin' || permission === 'write';
}

function lastLabeledBy(number) {
  return apiList(`repos/${REPO}/issues/${number}/events?per_page=100`)
    .filter((event) => event.event === 'labeled' && event.label.name === LABEL)
    .at(-1)?.actor?.login;
}

/** 人ごとの最後のレビューが「変更を求める」のままか。コメントだけのレビューでは取り消されない。 */
function hasChangesRequested(number) {
  const latest = new Map();
  for (const review of apiList(`repos/${REPO}/pulls/${number}/reviews?per_page=100`)) {
    if (review.state !== 'COMMENTED') latest.set(review.user?.login, review.state);
  }
  return [...latest.values()].includes('CHANGES_REQUESTED');
}

/** 変更されたパス。リネームは元のパスも含める（対象の領域から外へ移す変更を見落とさないため）。 */
function listFiles(number, count) {
  if (count > MAX_FILES) return null;
  const files = apiList(`repos/${REPO}/pulls/${number}/files?per_page=100`);
  if (files.length !== count) return null;
  return files.flatMap((file) => [file.filename, file.previous_filename ?? []].flat());
}

function latestCiGate(sha) {
  const { check_runs: runs } = api(
    'GET',
    `repos/${REPO}/commits/${sha}/check-runs?check_name=ci-gate&filter=all&per_page=100`,
  );
  const latest = runs
    .filter((run) => run.app.slug === 'github-actions')
    .sort((a, b) => a.id - b.id)
    .at(-1);
  return latest ? (latest.conclusion ?? latest.status) : 'none';
}

function listStatuses(sha) {
  return apiList(`repos/${REPO}/commits/${sha}/statuses?per_page=100`);
}

// 手元の token で書いた status は作成者が違うので、workflow が書いたものだけを信じる。
function latestStatus(statuses, context) {
  // API は新しい順に返す。
  return statuses.find((status) => status.context === context && status.creator?.login === BOT);
}

function toAiReview(status) {
  if (!status) return { state: 'none' };
  // レビューの run が取り消されると、判定を書く step も動かず pending が残る。
  if (status.state === 'pending' && isRunCompleted(status.target_url)) {
    return { state: 'lost', description: '判定を残さずに終わった' };
  }
  return { state: status.state, description: status.description };
}

function isRunCompleted(url) {
  const id = /\/actions\/runs\/(\d+)/u.exec(url ?? '')?.[1];
  return id !== undefined && api('GET', `repos/${REPO}/actions/runs/${id}`).status === 'completed';
}

/** 失敗したレビューも数えられるように、残ったコメントではなく run の名前（ai-review.yml の run-name）で数える。 */
function countAutoReviews(pr) {
  const pages = apiList(
    `repos/${REPO}/actions/workflows/ai-review.yml/runs?event=workflow_dispatch&created=>=${pr.createdAt}&per_page=100`,
  );
  return pages
    .flatMap((page) => page.workflow_runs)
    .filter((run) => run.display_title === `AI review #${pr.number}`).length;
}

function addLabel(number) {
  try {
    api('POST', `repos/${REPO}/labels`, {
      name: LABEL,
      color: 'd93f0b',
      description: '人がマージする',
    });
  } catch {
    // 既にある。
  }
  api('POST', `repos/${REPO}/issues/${number}/labels`, { labels: [LABEL] });
}

function createComment(number, text) {
  api('POST', `repos/${REPO}/issues/${number}/comments`, { body: toCommentBody(text) });
}

/** 最後に付けたコメントを書き換える。 */
function updateComment(number, text) {
  const body = toCommentBody(text);
  const comment = apiList(`repos/${REPO}/issues/${number}/comments?per_page=100`).findLast(
    ({ user, body: current }) => user.login === BOT && current.startsWith(COMMENT_MARKER),
  );
  if (comment && comment.body !== body) {
    api('PATCH', `repos/${REPO}/issues/comments/${comment.id}`, { body });
  }
}

function toCommentBody(text) {
  return `${COMMENT_MARKER}\n${text}`;
}

function dispatch(workflow, inputs) {
  return api('POST', `repos/${REPO}/actions/workflows/${workflow}/dispatches`, {
    ref: DEFAULT_BRANCH,
    inputs,
    return_run_details: true,
  });
}

function api(method, path, body) {
  const args = ['api', '-X', method, path, ...(body ? ['--input', '-'] : [])];
  const output = gh(args, body && JSON.stringify(body));
  return output.trim() === '' ? undefined : JSON.parse(output);
}

function apiList(path) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', path])).flat();
}

function gh(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input: input ?? '',
    maxBuffer: 256 * 1024 * 1024,
  });
}

function firstLine(error) {
  return String(error.stderr || error.message).split('\n')[0];
}

await main();
