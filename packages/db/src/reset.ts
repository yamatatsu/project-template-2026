import { sql } from 'drizzle-orm';

import { db } from './client.ts';
import { formatMigrateError, runMigrations } from './migration/runner.ts';

// ローカルの DB を空にしてマイグレーションを当て直す。`vp run db:reset`（ルート）で流す。
// E2E が毎回同じ状態から始めるために使う（続けて `db:seed` を流す）。
//
// テーブルを空にするだけでは足りない。ファイルツリーのルート行のように、マイグレーションが入れる
// 行があるため、スキーマごと作り直して当て直す。

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

if (!isLocalDatabase()) {
  console.error(
    'db:reset はローカルの Postgres 専用です。DSQL_ENDPOINT が設定されているか、DATABASE_URL がローカルを指していません。',
  );
  process.exit(1);
}

// 管理テーブル（__migrations）も public にあるので、まとめて消えて全件当て直しになる。
await db.execute(sql`drop schema public cascade`);
await db.execute(sql`create schema public`);

const res = await runMigrations();
if (!res.ok) {
  console.error(formatMigrateError(res.error));
  if ('cause' in res.error && res.error.cause !== undefined) console.error(res.error.cause);
  process.exit(1);
}
console.log(`DB を作り直した: ${res.value.applied.join(', ')}`);

// pg の Pool が接続を保持しプロセスが終了しないため、明示的に終了する（cli.ts と同じ）。
process.exit(0);

function isLocalDatabase(): boolean {
  if (process.env.DSQL_ENDPOINT) return false;
  const url = process.env.DATABASE_URL;
  if (!url || !URL.canParse(url)) return false;
  return LOCAL_HOSTS.has(new URL(url).hostname);
}
