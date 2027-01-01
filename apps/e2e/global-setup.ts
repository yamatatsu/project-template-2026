import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { db } from '@icasu/db/client';
import { tasksTable } from '@icasu/db/schema';

const root = fileURLToPath(new URL('../..', import.meta.url));

// seed の日時を固定する。期限や作成日が実行日で変わると、スクリーンショットが毎日変わってしまう。
const SEED_BASE_TIME = '2026-07-01T09:00:00+09:00';

/**
 * 毎回同じ DB の状態から始める。前回の実行やこの worktree での手作業のデータに結果を左右させないため。
 * 消えるのはこの worktree の DB だけ（他の worktree はポートと compose プロジェクトが別）。
 *
 * 返す関数は、テストの成否によらず全テストの後に Playwright が呼ぶ。throw すると実行全体が失敗になる。
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  for (const script of ['db:reset', 'db:seed']) {
    execFileSync('vp', ['run', script], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, SEED_BASE_TIME },
    });
  }
  await warmUpOidcProvider();

  const seededIds = new Set((await findTasks()).map(({ id }) => id));
  return async () => {
    const leftovers = (await findTasks()).filter(({ id }) => !seededIds.has(id));
    await db.$client.end();
    failOnLeftovers(leftovers.map(({ title }) => title));
  };
}

/**
 * 起動直後の oidc-server-mock は最初の JWKS の応答が遅く、backend の ID トークン検証が
 * タイムアウトしてログインに失敗することがある。先に 1 回取らせておく。
 */
async function warmUpOidcProvider(): Promise<void> {
  const jwksUrl = process.env.OIDC_JWKS_URL;
  if (!jwksUrl) return;
  await fetch(jwksUrl, { signal: AbortSignal.timeout(30_000) });
}

async function findTasks(): Promise<{ id: string; title: string }[]> {
  // API にはログインが要り、ログインのテストが落ちると使えないので、DB を直接読む。
  return db.select({ id: tasksTable.id, title: tasksTable.title }).from(tasksTable);
}

/** 消し忘れは、残した spec ではなく後に流れるスクリーンショットの比較を落とすので、原因として名指しする。 */
function failOnLeftovers(titles: string[]): void {
  if (titles.length === 0) return;
  throw new Error(
    [
      `E2E が作ったタスクが ${titles.length} 件残っている:`,
      ...titles.map((title) => `- ${title}`),
      'タスクを作ったテストの後片付けを直す（apps/e2e/CLAUDE.md「テストの書き方」）。',
      'ほかに落ちたテストがあれば、途中で落ちたために残ったか、残ったタスクが画面に写って落ちた可能性がある。',
    ].join('\n'),
  );
}
