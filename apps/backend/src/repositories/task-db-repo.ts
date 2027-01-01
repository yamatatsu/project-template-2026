import { db } from '@icasu/db/client';
import { taskCommentsTable, tasksTable } from '@icasu/db/schema';
import { err, ok, type Result } from '@icasu/simple-result';
import { and, eq } from 'drizzle-orm';

import type { Task } from '../entities/task.ts';
import {
  INITIAL_VERSION,
  incrementVersion,
  nullOnDataConflict,
  type Persisted,
  retryOnSerializationFailure,
  retryOnTransientAbort,
  toPersisted,
} from './shared/index.ts';

export async function findTask(id: string): Promise<Persisted<Task> | null> {
  const [existing] = await retryOnTransientAbort(() =>
    db.select().from(tasksTable).where(eq(tasksTable.id, id)),
  );
  return existing ? toPersisted(existing) : null;
}

/** 新規 Task を追加する。記録メタデータ（版の起点・タイムスタンプ）はここで打つ。 */
export async function addTask(task: Task): Promise<Persisted<Task>> {
  const now = new Date();
  const [created] = await retryOnTransientAbort(() =>
    db
      .insert(tasksTable)
      .values({
        ...task,
        version: INITIAL_VERSION,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
  );
  // insert が行を返さないのは不変条件違反（到達しない）。回復させず throw。
  if (!created) {
    throw new Error(`failed to insert task: ${task.id}`);
  }
  return toPersisted(created);
}

/**
 * 次の状態を永続化する。楽観ロックは `WHERE version = expectedVersion` の CAS で掛ける —— クライアントが
 * 土台にした版と DB の現在版の一致を判定する唯一の点（負けたら null。DSQL が競合で中断したときも同じ）。
 * 版は CAS を通った書き込みだけが `incrementVersion` で進める。
 */
export async function saveTask(
  task: Task,
  expectedVersion: number,
): Promise<Persisted<Task> | null> {
  // createdBy（作成者）は不変なので書き戻さない（万一上流で書き換わっていても永続化させない）。
  const { id, createdBy: _createdBy, ...fields } = task;
  const now = new Date();
  const rows = await nullOnDataConflict(() =>
    db
      .update(tasksTable)
      .set({ ...fields, updatedAt: now, version: incrementVersion(tasksTable) })
      .where(and(eq(tasksTable.id, id), eq(tasksTable.version, expectedVersion)))
      .returning(),
  );
  const saved = rows?.[0];
  return saved ? toPersisted(saved) : null;
}

/**
 * task を、付いているコメントごと取り除く。タスクを先に消すのは、ローカルの Postgres で同時の投稿と
 * 待ち合わせた後に、その投稿が足したコメントも消すため（逆順だと待つ前に消し終えていて残る）。
 */
export async function removeTask(id: string): Promise<Result<void, 'not-found' | 'conflict'>> {
  const result = await retryOnSerializationFailure(() =>
    db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(tasksTable)
        .where(eq(tasksTable.id, id))
        .returning({ id: tasksTable.id });
      if (!removed) return false;
      await tx.delete(taskCommentsTable).where(eq(taskCommentsTable.taskId, id));
      return true;
    }),
  );
  if (!result.ok) return result;
  return result.value ? ok(undefined) : err('not-found');
}
