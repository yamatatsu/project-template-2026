import { zValidator } from '@hono/zod-validator';
import { db } from '@icasu/db/client';
import { usersTable } from '@icasu/db/schema';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { auth } from '../middleware/auth.ts';
import { retryOnTransientAbort } from '../repositories/retry.ts';
import { rowToUserResponse, userIdParamSchema } from '../wire/user.ts';

// 読み取り系はドメイン層（entities/repo）を経由せず drizzle を直書きする（mini-CQRS。詳細は CLAUDE.md）。
// ワイヤ形だけは write と揃えるため rowToUserResponse で meta ネストに整形する。
export default new Hono().get(
  '/users/:id',
  auth({ action: 'user:read' }),
  zValidator('param', userIdParamSchema),
  async (c) => {
    const { id } = c.req.valid('param');

    const [user] = await retryOnTransientAbort(() =>
      db.select().from(usersTable).where(eq(usersTable.id, id)),
    );
    if (!user) {
      return c.json({ error: 'User not found' }, 404);
    }

    return c.json(rowToUserResponse(user));
  },
);
