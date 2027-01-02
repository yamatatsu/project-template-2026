import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { auth } from '../middleware/auth.ts';
import { removeTask } from '../repositories/task-db-repo.ts';
import { taskIdParamSchema } from '../wire/task.ts';

export default new Hono().delete(
  '/tasks/:id',
  auth({ action: 'task:write' }),
  zValidator('param', taskIdParamSchema),
  async (c) => {
    const { id } = c.req.valid('param');

    const removed = await removeTask(id);
    if (!removed.ok) {
      return removed.error === 'not-found'
        ? c.json({ error: 'Task not found' }, 404)
        : c.json({ error: 'Version conflict', entity: 'task', id }, 409);
    }

    audit(c, 'task.deleted', { target: { type: 'task', id } });
    return c.json({ success: true });
  },
);
