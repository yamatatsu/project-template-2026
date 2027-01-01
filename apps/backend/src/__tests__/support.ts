/**
 * テスト共通のインフラ（feature 非依存）。DB クライアントの差し替えとマイグレーション適用など、
 * DB に触れるテストならどこからでも使う。特定 feature に閉じたヘルパ（seed 等）はここに置かず、
 * その feature 配下の `__tests__/` に置く。
 *
 * `createTestDbModule` は vi.mock のファクトリから **動的 import 経由で**呼ぶこと
 * （`vi.mock('@icasu/db/client', () => import('../../__tests__/support.ts').then((m) => m.createTestDbModule()))`）。
 * vi.mock ファクトリはファイル先頭へ巻き上げられるため、トップレベル import した関数を直接
 * 参照すると初期化前アクセスになる。動的 import ならその制約を回避できる。
 */

import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import type { AuthEnv, SessionContext } from '@icasu/backend-auth';
import type { Table } from 'drizzle-orm';
import { type Env, Hono, type Schema } from 'hono';
import { vi } from 'vite-plus/test';

// 差し替え前の実クライアントの型（ランタイムは PGlite にモックされるが型はこれに合わせる）。
type TestDb = (typeof import('@icasu/db/client'))['db'];

/** `@icasu/db/client` の差し替えモジュール。PGlite 上の drizzle クライアントを返す。 */
export async function createTestDbModule() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const schema = await import('@icasu/db/schema');
  // 実物の定数を使う（実物の pg のプールも作られるが、クエリを投げなければ接続しない）。
  const { dbPoolMax } =
    await vi.importActual<typeof import('@icasu/db/client')>('@icasu/db/client');
  return { db: drizzle(new PGlite(), { schema }), dbPoolMax };
}

/** マイグレーションを適用する（各テストの `beforeAll` で呼ぶ）。 */
export async function migrateTestDb(db: unknown) {
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const { migrationsFolder } = await import('@icasu/db/migrations');
  await migrate(db as never, { migrationsFolder });
}

/**
 * 新規行の監査系カラム（id / version / 監査タイムスタンプ）をまとめて作るテスト専用ヘルパ。本番のカラム値
 * 決定はドメイン（`createTask` / `createUser`）が担い、これは seed が任意の行を素早く挿入するためだけのもの。
 */
export function newRowColumns() {
  const now = new Date();
  return { id: randomUUID(), version: 1, createdAt: now, updatedAt: now };
}

/** Aurora DSQL が中断で返すエラー（SQLSTATE はどれも 40001 で、種類はメッセージにしか出ない）。 */
const DSQL_OCC_MESSAGES = {
  OC000: 'change conflicts with another transaction (OC000)',
  OC001: 'schema has been updated by another transaction (OC001)',
  OC002: 'system setting has been updated (OC002)',
  OC999: 'a code that does not exist yet (OC999)',
};

/**
 * `run` の間だけ、`table` への書き込みを DSQL の OCC と同じエラーで失敗させる。PGlite では競合を起こせ
 * ないので、トリガーで代わりに投げる。DSQL は競合を commit 時に検出するため、遅延制約トリガーで commit まで
 * 遅らせる。
 *
 * `times` を渡すと、その回数だけ失敗させた後は成功させる（再試行の検証用）。
 */
export async function withDsqlOccError<T>(
  db: TestDb,
  { table, code, times }: { table: Table; code: keyof typeof DSQL_OCC_MESSAGES; times?: number },
  run: () => Promise<T>,
): Promise<T> {
  const { sql } = await import('drizzle-orm');
  // シーケンスは rollback されても戻らないので、中断されたトランザクションの回数を数えられる。
  await db.execute(sql`CREATE SEQUENCE occ_error_count`);
  const condition = times === undefined ? 'true' : `nextval('occ_error_count') <= ${times}`;
  await db.execute(sql`
    CREATE FUNCTION raise_occ_error() RETURNS trigger LANGUAGE plpgsql AS ${sql.raw(
      `$$ BEGIN
        IF ${condition} THEN
          RAISE EXCEPTION '${DSQL_OCC_MESSAGES[code]}' USING ERRCODE = '40001';
        END IF;
        RETURN NULL;
      END $$`,
    )}
  `);
  await db.execute(sql`
    CREATE CONSTRAINT TRIGGER occ_error AFTER INSERT OR UPDATE OR DELETE ON ${table}
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION raise_occ_error()
  `);
  try {
    return await run();
  } finally {
    await db.execute(sql`DROP FUNCTION raise_occ_error CASCADE`);
    await db.execute(sql`DROP SEQUENCE occ_error_count`);
  }
}

/**
 * `run` の間、トランザクションとその外の文のそれぞれを、最初の `times` 回だけ DSQL の中断と同じエラーで
 * 失敗させる。
 * トリガーを使う `withDsqlOccError` では起こせない、読み取りの中断も含む。中断した回数も返す。
 */
export async function withDsqlAborts<T>(
  db: TestDb,
  { code, times = 1 }: { code: keyof typeof DSQL_OCC_MESSAGES; times?: number },
  run: () => Promise<T>,
): Promise<{ result: T; abortCount: number }> {
  // 実体は PGlite。トランザクションの中の文は `query` を通らないので、外の文だけを失敗させられる。
  const client = (db as unknown as { $client: PGlite }).$client;
  const original = {
    query: client.query.bind(client),
    transaction: client.transaction.bind(client),
  };
  const abortsByUnit = new Map<string, number>();
  let abortCount = 0;
  const abortIfDue = (unit: string) => {
    const aborts = abortsByUnit.get(unit) ?? 0;
    if (aborts >= times) return;
    abortsByUnit.set(unit, aborts + 1);
    abortCount++;
    throw Object.assign(new Error(DSQL_OCC_MESSAGES[code]), { code: '40001' });
  };

  client.query = async <R>(...args: Parameters<PGlite['query']>) => {
    abortIfDue(JSON.stringify(args.slice(0, 2)));
    return original.query<R>(...args);
  };
  client.transaction = (callback) =>
    original.transaction(async (tx) => {
      const result = await callback(tx);
      // DSQL と同じく、中の文をすべて実行した後の commit で失敗させる。
      abortIfDue('transaction');
      return result;
    });
  try {
    const result = await run();
    return { result, abortCount };
  } finally {
    Object.assign(client, original);
  }
}

/** テスト用の既定 session。`userSub` を上書きして role 別ケースを作る。 */
export function testSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return { sessionId: 'test-session', userSub: 'test-user', email: undefined, ...overrides };
}

/**
 * session の `userSub` に対応する users 行を指定 role で seed する。write 系ルートは task:write
 * （admin 限定）を要求するため、既定の member（JIT プロビジョニング）ではなく admin を用意する用途。
 */
export async function seedSessionUser(
  db: TestDb,
  role: 'member' | 'admin',
  session: SessionContext = testSession(),
): Promise<void> {
  const { usersTable } = await import('@icasu/db/schema');
  await db.insert(usersTable).values({ ...newRowColumns(), userSub: session.userSub, role });
}

/**
 * ルート単体テスト用ハーネス。本番は合成点の `requireSession` が session を Context に載せるが、
 * ルート単体にはそれが無く、authZ ミドルウェアが `c.get('session')` で落ちる。リクエスト前に session を
 * 注入する薄い親 app で対象ルートを包み、認可まで込みで検証できるようにする。テストはこの戻り値を
 * `testClient` に渡して型付き RPC で叩く（`.route('/', app)` はスキーマ型を保つので RPC 型は維持される）。
 */
export function withSession<E extends Env, S extends Schema, P extends string>(
  app: Hono<E, S, P>,
  session: SessionContext,
) {
  return new Hono<AuthEnv>()
    .use('*', (c, next) => {
      c.set('session', session);
      return next();
    })
    .route('/', app);
}
