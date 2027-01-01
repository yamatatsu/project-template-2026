import { zValidator } from '@hono/zod-validator';
import { db } from '@icasu/db/client';
import { taskCommentsTable, tasksTable, usersTable } from '@icasu/db/schema';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { auth } from '../middleware/auth.ts';
import { retryOnTransientAbort } from '../repositories/retry.ts';
import { rowToTaskCommentResponse, type TaskCommentListResponse } from '../wire/task-comment.ts';
import { taskIdParamSchema } from '../wire/task.ts';

// 読み取り系はドメイン層を経由せず drizzle を直書きする（mini-CQRS。詳細は CLAUDE.md）。
export default new Hono().get(
  '/tasks/:id/comments',
  auth({ action: 'task:read' }),
  zValidator('param', taskIdParamSchema),
  async (c) => {
    const { id } = c.req.valid('param');

    const [[task], rows] = await Promise.all([
      retryOnTransientAbort(() =>
        db.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.id, id)),
      ),
      findManyComments(id),
    ]);
    if (!task) {
      return c.json({ error: 'Task not found' }, 404);
    }

    const body: TaskCommentListResponse = {
      items: rows.map(({ comment, userSub }) => rowToTaskCommentResponse(comment, userSub)),
    };
    return c.json(body);
  },
);

function findManyComments(taskId: string) {
  return retryOnTransientAbort(() =>
    db
      .select({ comment: taskCommentsTable, userSub: usersTable.userSub })
      .from(taskCommentsTable)
      // users の行は消さないので、inner join でコメントが落ちることはない。
      .innerJoin(usersTable, eq(usersTable.id, taskCommentsTable.createdBy))
      .where(eq(taskCommentsTable.taskId, taskId))
      // createdAt は同値になり得るので、id で全順序にして表示のたびに並びが変わらないようにする。
      .orderBy(asc(taskCommentsTable.createdAt), asc(taskCommentsTable.id)),
  );
}
