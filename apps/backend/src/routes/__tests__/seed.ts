import type {
  FileNodeRow,
  NewFileNodeRow,
  NewTask,
  NewTaskComment,
  NewUser,
  Task,
  TaskComment,
  User,
} from '@icasu/db/schema';

import { newRowColumns } from '../../__tests__/support.ts';

// 呼び出し側が渡す `db` は（型の上では）差し替え前の実クライアント。ランタイムでは PGlite に
// モックされるが、型は `@icasu/db/client` の `db` に合わせる。
type Db = (typeof import('@icasu/db/client'))['db'];

/**
 * task を 1 行 seed して返す（tasks ルートのテスト専用）。`.returning()` の先頭は
 * `Task | undefined` なので、呼び出し側で毎回ガードせずに済むよう、ここで存在を保証して返す。
 */
export async function seedTask(
  db: Db,
  values: Partial<NewTask> & { title: string },
): Promise<Task> {
  const { tasksTable } = await import('@icasu/db/schema');
  // status / priority はアプリが値を決める方針で DB デフォルトが無いため seed でも埋める。
  // id / version / タイムスタンプは newRowColumns() で付与する（呼び出し側で上書き可）。
  const [row] = await db
    .insert(tasksTable)
    .values({
      ...newRowColumns(),
      status: 'todo',
      priority: 'medium',
      ...values,
      createdBy: values.createdBy ?? (await seedCreator(db)),
    })
    .returning();
  if (!row) {
    throw new Error('failed to seed task');
  }
  return row;
}

/** task_comments を 1 行 seed して返す（コメントのルートとタスク削除のテスト用）。 */
export async function seedTaskComment(
  db: Db,
  values: Partial<NewTaskComment> & Pick<NewTaskComment, 'taskId'>,
): Promise<TaskComment> {
  const { taskCommentsTable } = await import('@icasu/db/schema');
  const [row] = await db
    .insert(taskCommentsTable)
    .values({
      ...newRowColumns(),
      body: 'seeded comment',
      ...values,
      createdBy: values.createdBy ?? (await seedCreator(db)),
    })
    .returning();
  if (!row) {
    throw new Error('failed to seed task comment');
  }
  return row;
}

/**
 * user を 1 行 seed して返す（users ルートのテスト専用）。session ユーザーを用意するだけなら
 * `seedSessionUser` を使い、id や version を検証に使う行にはこちらを使う。
 */
export async function seedUser(
  db: Db,
  values: Partial<NewUser> & Pick<NewUser, 'userSub' | 'role'>,
): Promise<User> {
  const { usersTable } = await import('@icasu/db/schema');
  const [row] = await db
    .insert(usersTable)
    .values({ ...newRowColumns(), ...values })
    .returning();
  if (!row) {
    throw new Error('failed to seed user');
  }
  return row;
}

/**
 * file_nodes を 1 行 seed して返す（files ルートと file-node repo のテスト用）。既定はルート直下・ready な
 * folder。file を seed するときは `kind: 'file'` を渡す（既定で pending の storageKey を持つ
 * ready なファイルにする）。マイグレーションが投入したルート行（ROOT_FILE_NODE_ID）を親の既定にする。
 */
export async function seedFileNode(
  db: Db,
  values: Partial<NewFileNodeRow> & { name: string },
): Promise<FileNodeRow> {
  const { ROOT_FILE_NODE_ID, fileNodesTable } = await import('@icasu/db/schema');
  const kind = values.kind ?? 'folder';
  const defaults =
    kind === 'folder'
      ? { status: 'ready' as const, storageKey: null, size: null, contentType: null }
      : {
          status: 'ready' as const,
          storageKey: `files/seed/${values.name}`,
          size: 10,
          contentType: 'text/plain',
        };
  const [row] = await db
    .insert(fileNodesTable)
    .values({
      ...newRowColumns(),
      parentId: ROOT_FILE_NODE_ID,
      kind,
      ...defaults,
      ...values,
      createdBy: values.createdBy ?? (await seedCreator(db)),
    })
    .returning();
  if (!row) {
    throw new Error('failed to seed file node');
  }
  return row;
}

/**
 * 作成者に関心が無いテストのための、既定の作成者の id を返す。`createdBy` が実在する user を指すように
 * 行も用意する。1 つのテストから何度も、並行にも呼ばれるので、既にあれば何もしない。
 */
export async function seedCreator(db: Db): Promise<string> {
  const { usersTable } = await import('@icasu/db/schema');
  await db
    .insert(usersTable)
    .values({ ...newRowColumns(), id: CREATOR_ID, userSub: 'seed-creator', role: 'member' })
    .onConflictDoNothing();
  return CREATOR_ID;
}

const CREATOR_ID = '00000000-0000-4000-8000-00000000c4ea';

/**
 * file_nodes をルート行以外すべて削除する（file_nodes を触るテストの afterEach 用）。ルート行は
 * マイグレーションが 1 回だけ投入する固定行なので、`db.delete(fileNodesTable)` で無条件に消すと
 * 以降のテストが軒並み「親フォルダが見つからない」404 になる。
 */
export async function clearFileNodes(db: Db): Promise<void> {
  const { ROOT_FILE_NODE_ID, fileNodesTable } = await import('@icasu/db/schema');
  const { ne } = await import('drizzle-orm');
  await db.delete(fileNodesTable).where(ne(fileNodesTable.id, ROOT_FILE_NODE_ID));
}
