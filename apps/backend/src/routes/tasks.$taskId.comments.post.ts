import { randomUUID } from 'node:crypto';

import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { createTaskComment } from '../entities/task-comment.ts';
import { auth } from '../middleware/auth.ts';
import { addTaskComment } from '../repositories/task-comment-db-repo.ts';
import { taskCommentInputSchema, toTaskCommentResponse } from '../wire/task-comment.ts';
import { taskIdParamSchema } from '../wire/task.ts';

export default new Hono().post(
  '/tasks/:id/comments',
  auth({ action: 'comment:write' }),
  zValidator('param', taskIdParamSchema),
  zValidator('json', taskCommentInputSchema),
  async (c) => {
    const { id: taskId } = c.req.valid('param');
    const { body } = c.req.valid('json');
    const user = c.get('user');

    const comment = createTaskComment({ taskId, body, createdBy: user.id }, { id: randomUUID() });
    const added = await addTaskComment(comment);
    if (!added.ok) {
      return added.error === 'task-not-found'
        ? c.json({ error: 'Task not found' }, 404)
        : c.json({ error: 'Version conflict', entity: 'task', id: taskId }, 409);
    }

    audit(c, 'comment.created', {
      target: { type: 'comment', id: comment.id },
      detail: { taskId },
    });
    return c.json(toTaskCommentResponse(added.value, user.userSub), 201);
  },
);
