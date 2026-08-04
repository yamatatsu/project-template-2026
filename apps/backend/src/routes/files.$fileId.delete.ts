import { zValidator } from '@hono/zod-validator';
import { deleteObjects } from '@icasu/object-storage';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { ROOT_FILE_NODE_ID } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import { removeFileNodeSubtree } from '../repositories/file-node-db-repo.ts';
import { fileNodeIdParamSchema } from '../wire/file-node.ts';

// フォルダは子孫ごと削除する。file にも動く（子孫が無いので単独行の削除になる）。
export default new Hono().delete(
  '/files/:id',
  auth({ action: 'file:write' }),
  zValidator('param', fileNodeIdParamSchema),
  async (c) => {
    const { id } = c.req.valid('param');

    if (id === ROOT_FILE_NODE_ID) {
      return c.json({ error: 'Cannot delete the root folder' }, 400);
    }

    const result = await removeFileNodeSubtree(id);
    if (!result.ok) {
      if (result.error.type === 'too-large') {
        return c.json({ error: 'Too many descendants to delete at once' }, 400);
      }
      if (result.error.type === 'too-deep') {
        return c.json({ error: 'Folder hierarchy is too deep to delete at once' }, 400);
      }
      return c.json({ error: 'Version conflict', entity: 'file', id }, 409);
    }
    if (!result.value) {
      return c.json({ error: 'File not found' }, 404);
    }

    // S3 より先に DB 行を消した後に呼ぶ（逆にすると実体が無いのに一覧に出る行が残る）。
    // 失敗しても 500 にはしない —— 残るのは孤児オブジェクトだけで、ユーザーからは正常に見える
    // （孤児オブジェクトの掃除は未実装。当面は放置する）。
    await deleteObjects(result.value.storageKeys);

    // 行を消した後では名前を引けなくなるため、削除前に読んだ name/parentId を detail に残す
    // （ADR 0008 —— 「行を消した後に何を消したのかが分からない」を避けるための decision 2）。
    audit(c, 'file.deleted', {
      target: { type: 'file', id },
      detail: { name: result.value.name, parentId: result.value.parentId },
    });
    return c.json({ success: true });
  },
);
