// AI レビューの判定（pass / needs-human）を決めて、JSON で標準出力に出す。
//
// AI が返した判定をそのまま使わず、渡した差分と画像を本当に読んだかを実行の記録と突き合わせる。
// 「読んでいない範囲: なし」という申告は、読めていないことに気付いていないときにも出るため。
// 判定が出せないときはすべて needs-human にする（根拠は docs/adr/0017-auto-merge-first.md の決定 5）。
//
// 必要な環境変数: GH_TOKEN, REPO（owner/name）, PR_NUMBER, REVIEW_OUTCOME（レビューの step の結果）, REVIEW_BASE,
// HEAD_SHA（PR の先頭）, DEFAULT_BRANCH, EXECUTION_FILE, STRUCTURED_OUTPUT
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const REVIEW_DIR = '.ai-review';
const ACCEPTANCE_DIR = 'apps/e2e/tests/acceptance';
// GitHub が返す「閉じる Issue」には `Refs` が含まれない。見逃すと黙って合格になるので、並べ方や URL の書き方に
// よらず、キーワードより後ろの行末までの番号をすべて拾う（拾いすぎても、人に渡ることがあるだけ）。
const LINK_LINES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\b:?\s+(.*)/giu;

function main() {
  const reasons = findReasons();
  const verdict = reasons.length === 0 ? 'pass' : 'needs-human';
  console.log(JSON.stringify({ verdict, reasons }));
}

function findReasons() {
  if (process.env.REVIEW_OUTCOME !== 'success') {
    return ['AI レビューが最後まで終わらなかった'];
  }
  const answer = parseJson(process.env.STRUCTURED_OUTPUT);
  const messages = parseJson(readIfExists(process.env.EXECUTION_FILE));
  if (!isAnswer(answer) || !Array.isArray(messages)) {
    return ['AI レビューの判定を読み取れなかった'];
  }

  const reasons = answer.verdict === 'pass' ? [] : answer.reasons;
  if (answer.verdict !== 'pass' && reasons.length === 0) {
    reasons.push('AI が人の確認を求めた（理由の記載なし）');
  }
  return [
    ...reasons,
    ...findOtherBase(),
    ...findEditedIssues(),
    ...findUnread(collectReads(messages)),
  ];
}

function isAnswer(value) {
  return (
    ['pass', 'needs-human'].includes(value?.verdict) &&
    Array.isArray(value.reasons) &&
    value.reasons.every((reason) => typeof reason === 'string')
  );
}

/** 判定は commit に残るので、別の base との差分だけを見た pass が、base を変えた後も効いてしまう。 */
function findOtherBase() {
  const { REVIEW_BASE: base, DEFAULT_BRANCH: defaultBranch } = process.env;
  return base === defaultBranch ? [] : [`base が ${defaultBranch} ではない PR をレビューした`];
}

/**
 * 受け入れ条件は、人が見る唯一の基準になる。実装に合わせて後から書き換えられた条件で合格にしないように、人に渡す。
 * エージェントは人と同じアカウントで動くので、誰が編集したかでは見分けられない。
 */
function findEditedIssues() {
  if (!changesAcceptanceTests()) return [];

  const pr = query(
    `pullRequest(number: $number) {
      createdAt body closingIssuesReferences(first: 50) { nodes { number lastEditedAt } }
    }`,
    Number(process.env.PR_NUMBER),
  ).pullRequest;
  const closing = pr.closingIssuesReferences.nodes;
  const known = new Set(closing.map(({ number }) => number));
  const others = findLinkedNumbers(pr.body)
    .filter((number) => !known.has(number))
    .map(
      (number) =>
        query(
          'issueOrPullRequest(number: $number) { ... on Issue { number lastEditedAt } }',
          number,
        ).issueOrPullRequest,
    );
  return [...closing, ...others]
    .filter(({ lastEditedAt }) => lastEditedAt && lastEditedAt > pr.createdAt)
    .map(({ number }) => `PR を作った後に Issue #${number} の本文が編集されている`);
}

function changesAcceptanceTests() {
  const range = `origin/${process.env.REVIEW_BASE}...${process.env.HEAD_SHA}`;
  // リネームで外へ移す変更も、元のパスで見つける。
  const args = ['diff', '--no-renames', '--name-only', range, '--', ACCEPTANCE_DIR];
  return execFileSync('git', args, { encoding: 'utf8' }) !== '';
}

function findLinkedNumbers(body) {
  const numbers = [...body.matchAll(LINK_LINES)].flatMap(([, rest]) =>
    [...rest.matchAll(/(?:#|\/issues\/)(\d+)/gu)].map(([, number]) => Number(number)),
  );
  return [...new Set(numbers)];
}

function query(selection, number) {
  const [owner, name] = process.env.REPO.split('/');
  const body = {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { ${selection} }
    }`,
    variables: { owner, name, number },
  };
  const output = execFileSync('gh', ['api', 'graphql', '--input', '-'], {
    encoding: 'utf8',
    input: JSON.stringify(body),
  });
  return JSON.parse(output).data.repository;
}

function findUnread(reads) {
  const parts = existsSync(REVIEW_DIR)
    ? readdirSync(REVIEW_DIR).filter((name) => name.endsWith('.diff'))
    : [];
  const images = readLines(join(REVIEW_DIR, 'images.txt'));
  if (parts.length === 0 && images.length === 0 && !existsSync(join(REVIEW_DIR, 'index.txt'))) {
    return ['レビューに渡す差分が無かった'];
  }

  const unread = parts.flatMap((name) => {
    const path = join(REVIEW_DIR, name);
    const missing = readLines(path).filter((line, i) => reads.lines.get(path)?.get(i + 1) !== line);
    return missing.length === 0
      ? []
      : [`差分の ${name} に読んでいない行がある（${missing.length} 行）`];
  });
  const unseen = images
    .filter((path) => !reads.images.has(path))
    .map((path) => `画像を見ていない: ${path}`);
  const binaries = readLines(join(REVIEW_DIR, 'binaries.txt')).map(
    (path) => `中身を読めないファイルの変更がある: ${path}`,
  );
  return [...unread, ...unseen, ...binaries];
}

/** Read が実際に返した行と画像を集める。長くて途中で切られた行は元の行と一致せず、読んだことにならない。 */
function collectReads(messages) {
  const lines = new Map();
  const images = new Set();
  const paths = new Map();
  for (const block of messages.flatMap(contentBlocks)) {
    if (block.type === 'tool_use' && block.name === 'Read') {
      paths.set(block.id, relative(process.cwd(), String(block.input?.file_path)));
    }
    if (block.type !== 'tool_result' || block.is_error || !paths.has(block.tool_use_id)) continue;

    const path = paths.get(block.tool_use_id);
    for (const item of resultItems(block.content)) {
      if (item.type === 'image') images.add(path);
      if (item.type !== 'text') continue;
      if (!lines.has(path)) lines.set(path, new Map());
      for (const line of item.text.split('\n')) {
        const numbered = /^\s*(\d+)\t(.*)$/su.exec(line);
        if (numbered) lines.get(path).set(Number(numbered[1]), numbered[2]);
      }
    }
  }
  return { lines, images };
}

function contentBlocks(message) {
  const content = message?.message?.content;
  return Array.isArray(content) ? content : [];
}

function resultItems(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [];
}

function readLines(path) {
  const text = readIfExists(path) ?? '';
  return text === '' ? [] : text.replace(/\n$/u, '').split('\n');
}

function readIfExists(path) {
  return path && existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function parseJson(text) {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
}

main();
