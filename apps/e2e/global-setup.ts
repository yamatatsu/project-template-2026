import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

// seed の日時を固定する。期限や作成日が実行日で変わると、スクリーンショットが毎日変わってしまう。
const SEED_BASE_TIME = '2026-07-01T09:00:00+09:00';

/**
 * 毎回同じ DB の状態から始める。前回の実行やこの worktree での手作業のデータに結果を左右させないため。
 * 消えるのはこの worktree の DB だけ（他の worktree はポートと compose プロジェクトが別）。
 */
export default async function globalSetup(): Promise<void> {
  for (const script of ['db:reset', 'db:seed']) {
    execFileSync('vp', ['run', script], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, SEED_BASE_TIME },
    });
  }
  await warmUpOidcProvider();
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
