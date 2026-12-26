// AI レビューの判定（pass / needs-human）を決めて、JSON で標準出力に出す。
//
// AI が返した判定をそのまま使わず、渡した差分と画像を本当に読んだかを実行の記録と突き合わせる。
// 「読んでいない範囲: なし」という申告は、読めていないことに気付いていないときにも出るため。
// 判定が出せないときはすべて needs-human にする（根拠は docs/adr/0017-auto-merge-first.md の決定 5）。
//
// 必要な環境変数: REVIEW_OUTCOME（レビューの step の結果）, REVIEW_BASE, DEFAULT_BRANCH, EXECUTION_FILE,
// STRUCTURED_OUTPUT
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const REVIEW_DIR = '.ai-review';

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
  return [...reasons, ...findOtherBase(), ...findUnread(collectReads(messages))];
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
