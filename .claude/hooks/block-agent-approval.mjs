#!/usr/bin/env node
// PreToolUse(Bash) hook: エージェントが受け入れテストを自分で承認することを拒否する。
//
// エージェントは人と同じ GitHub アカウントで動くので、CI 側ではコメントした主体を区別できない。
// 書き方を変えれば避けられるため、うっかり承認することを防ぐ歯止めであり、確実な分離ではない。

const REASON = [
  '`/approve-tests` は人が受け入れテストを承認するためのコメントで、エージェントは書けません。',
  'PR に承認待ちの差分が出ていることをユーザーに伝えて、承認を頼んでください。',
].join('\n');

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

const command = readCommand(raw);
const postsComment = /\bgh\s+(?:pr|issue)\s+(?:comment|review)\b|\bgh\s+api\b[\s\S]*\bcomments\b/;

if (postsComment.test(command) && command.includes('/approve-tests')) {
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
