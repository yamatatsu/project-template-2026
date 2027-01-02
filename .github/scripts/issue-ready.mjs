// 人が了承した Issue（ラベル `ready`）を、着手の対象にしてよいかを扱う。ラベルの意味は docs/guides/auto-merge.html。
//
//   node issue-ready.mjs check <番号>   着手の対象かを、JSON（{ startable, reasons }）で標準出力に出す
//   node issue-ready.mjs revoke <番号>  本文が了承の後に編集されていれば、`ready` を外して理由をコメントする
//
// 必要な環境変数: GH_TOKEN（手元では gh のログインでよい）, REPO（owner/name）
// revoke だけ: EDITED_AT（本文が編集された時刻）
// 任意: COMMENT_RETRY_MS（テストで待ち時間を縮める）
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const { REPO, EDITED_AT } = process.env;
const READY = 'ready';
// `ready` が残っていても、先に別の人やエージェントが動くべき状態。
const BUSY = ['in-progress', 'needs-decision'];

async function main([command, id]) {
  const number = Number(id);
  if (!REPO || !Number.isInteger(number) || number <= 0)
    throw new Error('REPO と Issue の番号が要る');

  if (command === 'check') {
    const reasons = findBlockers(number);
    console.log(JSON.stringify({ startable: reasons.length === 0, reasons }));
  } else if (command === 'revoke') {
    await revoke(number);
  } else {
    throw new Error(`知らないコマンド: ${command}`);
  }
}

/** 着手の対象にならない理由。無ければ対象になる。 */
function findBlockers(number) {
  const issue = api('GET', `repos/${REPO}/issues/${number}`);
  if (issue.pull_request) return ['Issue ではなく PR'];

  const labels = labelNames(issue);
  const reasons = [];
  if (issue.state !== 'open') reasons.push('閉じている');
  if (!labels.includes(READY)) {
    reasons.push(`人が了承していない（ラベル ${READY} が無い）`);
  } else if (isApprovalStale(number, fetchLastEditedAt(number))) {
    // revoke の run が終わる前や失敗したときに、了承されていない本文で着手しないようにする。
    reasons.push('了承の後に本文が編集されている');
  }
  for (const label of BUSY.filter((name) => labels.includes(name))) {
    reasons.push(`ラベル ${label} が付いている`);
  }
  const open = apiList(`repos/${REPO}/issues/${number}/dependencies/blocked_by?per_page=100`)
    .filter(({ state }) => state === 'open')
    .map((blocker) => blocker.html_url);
  if (open.length > 0) reasons.push(`依存先が閉じていない（${open.join(' ')}）`);
  return reasons;
}

async function revoke(number) {
  if (!EDITED_AT) throw new Error('EDITED_AT が要る');
  const issue = api('GET', `repos/${REPO}/issues/${number}`);
  if (!labelNames(issue).includes(READY) || !isApprovalStale(number, EDITED_AT)) return;

  // コメントに失敗しても、了承されていない本文に `ready` が残らないように、先に外す。
  api('DELETE', `repos/${REPO}/issues/${number}/labels/${READY}`);
  await comment(
    number,
    `本文が編集されたので、ラベル \`${READY}\`（着手可）を外した。今の本文でよければ、人が付け直す。`,
  );
}

/** ラベルを外した後なので、run をやり直しても理由は残らない。一時的な失敗なら、ここで試し直す。 */
async function comment(number, body, retries = 3) {
  try {
    api('POST', `repos/${REPO}/issues/${number}/comments`, { body });
  } catch (error) {
    if (retries === 0) throw error;
    await sleep(Number(process.env.COMMENT_RETRY_MS ?? 5000));
    await comment(number, body, retries - 1);
  }
}

/** 編集の後に付け直されていれば、今の本文が了承されている。同じ秒なら、前後が分からないので編集を後とみなす。 */
function isApprovalStale(number, editedAt) {
  if (!editedAt) return false;
  const approvedAt = apiList(`repos/${REPO}/issues/${number}/events?per_page=100`)
    .filter(({ event, label }) => event === 'labeled' && label.name === READY)
    .at(-1)?.created_at;
  return !approvedAt || Date.parse(editedAt) >= Date.parse(approvedAt);
}

/** 本文が最後に編集された時刻。REST の updated_at はコメントやラベルでも進むので使えない。 */
function fetchLastEditedAt(number) {
  const [owner, name] = REPO.split('/');
  const { data } = api('POST', 'graphql', {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { issue(number: $number) { lastEditedAt } }
    }`,
    variables: { owner, name, number },
  });
  return data.repository.issue.lastEditedAt;
}

function labelNames(issue) {
  return issue.labels.map(({ name }) => name);
}

function api(method, path, body) {
  const output = gh(['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], body);
  return output.trim() === '' ? undefined : JSON.parse(output);
}

function apiList(path) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', path])).flat();
}

function gh(args, body) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input: body ? JSON.stringify(body) : '',
    maxBuffer: 64 * 1024 * 1024,
  });
}

await main(process.argv.slice(2));
