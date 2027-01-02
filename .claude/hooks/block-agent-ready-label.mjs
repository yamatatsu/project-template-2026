#!/usr/bin/env node
// PreToolUse(Bash) hook: エージェントが Issue にラベル `ready`（着手可）を付けることを拒否する。
//
// `ready` は、人が受け入れ条件を読んで了承した印。エージェントは人と同じ GitHub アカウントで動くので、GitHub 側では
// 付けた主体を区別できない。書き方を変えれば避けられるため、うっかり付けることを防ぐ歯止めであり、確実な分離ではない。

const LABEL = 'ready';
const REASON = [
  'ラベル `ready`（着手可）は、人が Issue の受け入れ条件を了承した印で、エージェントは付けられません。',
  'Issue を読んで、よければラベルを付けてほしいとユーザーに伝えてください。',
].join('\n');

// 引用符付きの部分が `"bug","ready"` のように続いても、シェルは 1 つの値として渡す。
const VALUE = String.raw`((?:"[^"]*"|'[^']*'|[^\s"'])+)`;
const ADD_FLAG = new RegExp(String.raw`--add-label(?:\s+|=)${VALUE}`, 'gu');
const CREATE_FLAG = new RegExp(String.raw`(?:^|\s)(?:--label(?:\s+|=)|-l\s*=?)${VALUE}`, 'gu');
// クエリ文字列の `?labels=ready`（一覧の絞り込み）は含めない。
const API_FIELD = /(?:^|[\s'"{,])labels(?:\[\])?['"]?\s*[=:]\s*(\[[^\]]*\]|\S+)/gu;

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

if (addsReady(readCommand(raw))) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: REASON,
      },
    }),
  );
}

/**
 * @param {string} command
 * @returns {boolean}
 */
function addsReady(command) {
  if (!/\bgh\b/u.test(command)) return false;
  if (hasLabel(command, ADD_FLAG)) return true;

  const create = /\bissue\s[\s\S]*?\b(?:create|new)\b([\s\S]*)/u.exec(command);
  if (create && hasLabel(create[1] ?? '', CREATE_FLAG)) return true;

  if (!/\bapi\b/u.test(command)) return false;
  // GraphQL ではラベルを ID で渡すので、どのラベルか分からない。
  if (command.includes('addLabelsToLabelable')) return true;
  if (!/\/issues\b/u.test(command)) return false;
  const sendsInput = /\/labels\b/u.test(command) && command.includes('--input');
  return hasLabel(command, API_FIELD) || (sendsInput && /\bready\b/iu.test(command));
}

/**
 * @param {string} command
 * @param {RegExp} pattern 1 つ目のグループがラベルの並び
 * @returns {boolean}
 */
function hasLabel(command, pattern) {
  return [...command.matchAll(pattern)].some(([, value = '']) =>
    // GitHub はラベルの大文字と小文字を区別しない。
    value.split(/[\s,[\]{}"']+/u).some((name) => name.toLowerCase() === LABEL),
  );
}

/**
 * @param {string} json
 * @returns {string}
 */
function readCommand(json) {
  try {
    const value = JSON.parse(json)?.tool_input?.command;
    return typeof value === 'string' ? value : '';
  } catch {
    // 入力を読めないだけで、すべての Bash を止めない。
    return '';
  }
}
