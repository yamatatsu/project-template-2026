import { db } from '@icasu/db/client';
import { taskCommentsTable, tasksTable } from '@icasu/db/schema';
import { err, ok, type Result } from '@icasu/simple-result';
import { eq } from 'drizzle-orm';

import type { TaskComment } from '../entities/task-comment.ts';
import {
  INITIAL_VERSION,
  type Persisted,
  retryOnSerializationFailure,
  toPersisted,
} from './shared/index.ts';

/**
 * コメントを追加する。タスクを `FOR KEY SHARE` で読んでから書くのは、読んだ後に消されて外部キー違反（500）になるのを
 * 防ぐため（docs/specs/optimistic-lock.md「読んだ行が消えないことに依存する書き込み」）。
 */
export async function addTaskComment(
  comment: TaskComment,
): Promise<Result<Persisted<TaskComment>, 'task-not-found' | 'conflict'>> {
  const result = await retryOnSerializationFailure(() =>
    db.transaction(async (tx) => {
      const [task] = await tx
        .select({ id: tasksTable.id })
        .from(tasksTable)
        .where(eq(tasksTable.id, comment.taskId))
        .for('key share');
      if (!task) return null;

      const now = new Date();
      const [created] = await tx
        .insert(taskCommentsTable)
        .values({ ...comment, version: INITIAL_VERSION, createdAt: now, updatedAt: now })
        .returning();
      // insert が行を返さないのは不変条件違反（到達しない）。回復させず throw。
      if (!created) {
        throw new Error(`failed to insert task comment: ${comment.id}`);
      }
      return toPersisted(created);
    }),
  );
  if (!result.ok) return result;
  return result.value ? ok(result.value) : err('task-not-found');
}
