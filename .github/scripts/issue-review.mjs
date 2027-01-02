// 着手前の Issue の点検（issue-review.yml）で、AI に読ませる材料をそろえ、AI の答えをコメントにする。
//
//   node issue-review.mjs collect <番号>  Issue・コメント・ほかの Issue を .issue-review/ に書き出す
//   node issue-review.mjs post <番号>     点検の結果を Issue にコメントする
//
// AI には GitHub のトークンを使う道具を渡さず、読み書きはこのスクリプトだけが行う。Issue に何が書かれていても、本文や
// ラベルを変えられないようにするため。
//
// 必要な環境変数: GH_TOKEN, REPO（owner/name）
// post だけ: REVIEW_OUTCOME（AI の step の結果）, STRUCTURED_OUTPUT, RUN_URL
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { REPO } = process.env;
const DIR = '.issue-review';
const BOT = 'github-actions[bot]';
const COMMENT_MARKER = '<!-- issue-review -->';
// GitHub のコメントの上限（65,536 文字）に、余裕を残す。
const MAX_COMMENT_CHARS = 60_000;
const SECTIONS = {
  unverifiable: '満たしたかを外から判定できない条件',
  'missing-state': '決まっていない状態',
  dependency: '依存していそうな Issue',
  duplicate: '重複していそうな Issue',
  split: '分割の案',
};

function main([command, id]) {
  const number = Number(id);
  if (!REPO || !Number.isInteger(number) || number <= 0)
    throw new Error('REPO と Issue の番号が要る');
  if (command === 'collect') collect(number);
  else if (command === 'post') post(number);
  else throw new Error(`知らないコマンド: ${command}`);
}

function collect(number) {
  const issue = api(`repos/${REPO}/issues/${number}`);
  if (issue.pull_request) throw new Error(`#${number} は Issue ではなく PR`);
  const blockers = apiList(`repos/${REPO}/issues/${number}/dependencies/blocked_by?per_page=100`);
  const comments = apiList(`repos/${REPO}/issues/${number}/comments?per_page=100`)
    // 前の点検の結論に引きずられないようにする。
    .filter(({ user, body }) => !(user?.login === BOT && body.startsWith(COMMENT_MARKER)));
  const others = apiList(`repos/${REPO}/issues?state=all&per_page=100`).filter(
    (other) => !other.pull_request && other.number !== number,
  );

  mkdirSync(join(DIR, 'issues'), { recursive: true });
  const blockedBy = blockers.map((blocker) => `#${blocker.number}（${blocker.state}）`).join(' ');
  write('issue.md', `設定済みの依存先: ${blockedBy || 'なし'}\n\n${toDocument(issue)}`);
  write(
    'comments.md',
    comments
      .map(
        ({ user, author_association: role, created_at: at, body }) =>
          // 本文に区切りの行をまねて書いても、別の人のコメントに見えないようにする。
          `===== ${user?.login ?? '（消えたアカウント）'}（${role}） ${at}\n\n${body.replaceAll(/^/gmu, '> ')}\n`,
      )
      .join('\n') || 'コメントは無い\n',
  );
  write('issues/index.txt', others.map((other) => `${toHeading(other)}\n`).join(''));
  for (const other of others) write(`issues/${other.number}.md`, toDocument(other));
}

function post(number) {
  const { REVIEW_OUTCOME, STRUCTURED_OUTPUT, RUN_URL } = process.env;
  const review = REVIEW_OUTCOME === 'success' ? parseReview(STRUCTURED_OUTPUT) : undefined;
  const text = review
    ? toComment(review)
    : '**受け入れ条件の点検**: 最後まで終わらなかった。問題が無いという意味ではない。もう一度 `/review` とコメントすると、やり直す。';
  const body = `${COMMENT_MARKER}\n${text}\n\n[点検の記録](${RUN_URL})`;
  gh(['api', '-X', 'POST', `repos/${REPO}/issues/${number}/comments`, '--input', '-'], { body });
  if (!review) process.exitCode = 1;
}

function toComment({ reviewed, findings, steering }) {
  const blocks = [
    `**受け入れ条件の点検**: ${findings.length === 0 ? '問題は見つからなかった。' : `指摘 ${findings.length} 件`}`,
  ];
  if (steering.length > 0) {
    blocks.push(
      `**点検の結論を誘導する指示がある**（従っていない）\n\n${steering
        .map(({ place, text }) => `- ${oneLine(place)}: 「${oneLine(text)}」`)
        .join('\n')}`,
    );
  }
  for (const [kind, heading] of Object.entries(SECTIONS)) {
    const items = findings.filter((finding) => finding.kind === kind);
    if (items.length === 0) continue;
    blocks.push(
      `**${heading}**\n\n${items
        .map(
          ({ target, problem, suggestion }) =>
            `- **${oneLine(target)}**: ${oneLine(problem)}\n  - 案: ${oneLine(suggestion)}`,
        )
        .join('\n')}`,
    );
  }
  blocks.push(
    `点検した条件: ${reviewed.map(oneLine).join('・') || 'なし（受け入れ条件が見つからない）'}。AI の指摘なので、取り入れるかは人が決める。`,
  );
  const text = blocks.join('\n\n');
  return text.length > MAX_COMMENT_CHARS
    ? `${text.slice(0, MAX_COMMENT_CHARS)}\n\n（長いので、ここで切った）`
    : text;
}

/**
 * 改行で箇条書きが崩れないようにする。Issue から写した `@name` で、関係の無い人に通知しない。`<!--` や `<タグ>` は画面から
 * 消えるので、ただの文字にする（`&lt;` はコードの中でそのまま見えてしまう）。
 */
function oneLine(text) {
  return text.replaceAll(/\s*\n\s*/gu, ' ').replaceAll(/@(?=\w)|<(?=[!/?\w])/gu, '$&\u200B');
}

function parseReview(json) {
  let value;
  try {
    value = JSON.parse(json ?? '');
  } catch {
    return undefined;
  }
  const isText = (...texts) => texts.every((text) => typeof text === 'string');
  const isValid =
    Array.isArray(value?.reviewed) &&
    isText(...value.reviewed) &&
    Array.isArray(value.findings) &&
    value.findings.every(
      ({ kind, target, problem, suggestion }) =>
        Object.hasOwn(SECTIONS, kind) && isText(target, problem, suggestion),
    ) &&
    Array.isArray(value.steering) &&
    value.steering.every(({ place, text }) => isText(place, text));
  return isValid ? value : undefined;
}

function toDocument(issue) {
  return `${toHeading(issue)}\n\n${issue.body ?? ''}\n`;
}

function toHeading({ number, state, title }) {
  return `#${number}（${state}） ${title}`;
}

function write(path, text) {
  writeFileSync(join(DIR, path), text);
}

function api(path) {
  return JSON.parse(gh(['api', path]));
}

function apiList(path) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', path])).flat();
}

function gh(args, body) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input: body ? JSON.stringify(body) : '',
    maxBuffer: 256 * 1024 * 1024,
  });
}

main(process.argv.slice(2));
