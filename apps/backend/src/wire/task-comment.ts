import type { TaskComment as TaskCommentRow } from '@icasu/db/schema';
import { z } from 'zod';

import type { TaskComment } from '../entities/task-comment.ts';
import type { Persisted } from '../repositories/types.ts';

export const taskCommentInputSchema = z.object({
  // trim した値に置き換えない。書き手が入れた改行や字下げを残すため、空白だけかどうかの判定にだけ使う。
  body: z
    .string()
    .max(2000)
    .refine((body) => body.trim() !== '', 'Body is required'),
});

export type TaskCommentResponse = {
  id: string;
  taskId: string;
  body: string;
  // createdBy（users.id）だけでは投稿者を画面に出せず、自分の投稿かも判定できないので、user_sub も返す。
  createdBy: string;
  createdByUserSub: string;
  meta: {
    version: number;
    createdAt: string;
    updatedAt: string;
  };
};

// total を持たないのは、ページ分割せず常に全件を返すため。
export type TaskCommentListResponse = {
  items: TaskCommentResponse[];
};

/** write 側: 永続化済みの TaskComment をワイヤ形へエンコードする。 */
export function toTaskCommentResponse(
  { value: comment, version, createdAt, updatedAt }: Persisted<TaskComment>,
  createdByUserSub: string,
): TaskCommentResponse {
  return {
    id: comment.id,
    taskId: comment.taskId,
    body: comment.body,
    createdBy: comment.createdBy,
    createdByUserSub,
    meta: {
      version,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    },
  };
}

/** read 側: drizzle 行をワイヤ形へエンコードする。返り値型を write 側と共有し、形が割れないことを型で保証する。 */
export function rowToTaskCommentResponse(
  row: TaskCommentRow,
  createdByUserSub: string,
): TaskCommentResponse {
  return {
    id: row.id,
    taskId: row.taskId,
    body: row.body,
    createdBy: row.createdBy,
    createdByUserSub,
    meta: {
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
}
