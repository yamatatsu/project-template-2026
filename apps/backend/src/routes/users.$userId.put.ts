import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { applyRoleChange } from '../entities/user.ts';
import { auth } from '../middleware/auth.ts';
import { findUser, saveUser } from '../repositories/user-db-repo.ts';
import { conditionalUserInputSchema, toUserResponse, userIdParamSchema } from '../wire/user.ts';

export default new Hono().put(
  '/users/:id',
  auth({ action: 'user:write' }),
  zValidator('param', userIdParamSchema),
  zValidator('json', conditionalUserInputSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { expectedVersion, role } = c.req.valid('json');

    const existing = await findUser(id);
    if (!existing) {
      return c.json({ error: 'User not found' }, 404);
    }

    const next = applyRoleChange(existing.value, role, { actorId: c.get('user').id });
    if (!next.ok) {
      // authZ ミドルウェアの 403（権限不足）とクライアントが区別できるよう reason を付ける。
      return c.json({ error: 'forbidden', reason: next.error.type }, 403);
    }

    const saved = await saveUser(next.value, expectedVersion);
    if (!saved) {
      return c.json({ error: 'Version conflict', entity: 'user', id }, 409);
    }

    // 同じ role での PUT も成功するが、権限は動いていないので「変更された」という証跡は残さない。
    if (existing.value.role !== saved.value.role) {
      audit(c, 'user.role_changed', {
        target: { type: 'user', id },
        detail: {
          fromVersion: existing.version,
          toVersion: saved.version,
          fromRole: existing.value.role,
          toRole: saved.value.role,
        },
      });
    }
    return c.json(toUserResponse(saved));
  },
);
