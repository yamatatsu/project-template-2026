import { zValidator } from '@hono/zod-validator';
import { db } from '@icasu/db/client';
import { fileNodesTable } from '@icasu/db/schema';
import { and, asc, eq, ne } from 'drizzle-orm';
import { Hono } from 'hono';

import { ROOT_FILE_NODE_ID } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import { retryOnTransientAbort } from '../repositories/retry.ts';
import { fileNodeListQuerySchema, rowToFileNodeResponse } from '../wire/file-node.ts';
import type { FileNodeResponse } from '../wire/file-node.ts';

// 指定した親フォルダの直下だけを返す（ツリー全体は返さない。widget の request-data / 初回一覧に
// 対応し、階層を降りるたびに呼ばれる）。
// 読み取り系はドメイン層を経由せず drizzle を直書きする（mini-CQRS）。ルート行自身は一覧に出さない。
export default new Hono().get(
  '/files',
  auth({ action: 'file:read' }),
  zValidator('query', fileNodeListQuerySchema),
  async (c) => {
    const { parentId } = c.req.valid('query');

    const rows = await retryOnTransientAbort(() =>
      db
        .select()
        .from(fileNodesTable)
        .where(
          and(
            eq(fileNodesTable.parentId, parentId),
            eq(fileNodesTable.status, 'ready'),
            ne(fileNodesTable.id, ROOT_FILE_NODE_ID),
          ),
        )
        .orderBy(asc(fileNodesTable.name)),
    );

    const body: FileNodeResponse[] = rows.map(rowToFileNodeResponse);
    return c.json(body);
  },
);
