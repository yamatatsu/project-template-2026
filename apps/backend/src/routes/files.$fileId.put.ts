import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import type { Folder, ReadyFile } from '../entities/file-node.ts';
import { ROOT_FILE_NODE_ID, relocateFile, relocateFolder } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import {
  findAncestorIds,
  findFileNode,
  findParentFolder,
  saveFileNode,
} from '../repositories/file-node-db-repo.ts';
import {
  fileNodeIdParamSchema,
  fileNodeLocationInputSchema,
  toFileNodeResponse,
} from '../wire/file-node.ts';

// ファイル／フォルダの置き場所（parentId）と名前を差し替える —— リネームと移動の両方をこの 1 本が
// 担う。別 endpoint に分けないのは、PUT のボディが全体置換で、サーバは受信形から判別できないため。
// S3 のオブジェクトは動かさない（キーは論理位置から独立しているので、位置と名前の変更は DB だけで
// 完結する。ADR 0007）。
export default new Hono().put(
  '/files/:id',
  auth({ action: 'file:write' }),
  zValidator('param', fileNodeIdParamSchema),
  zValidator('json', fileNodeLocationInputSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { parentId, name, expectedVersion } = c.req.valid('json');

    if (id === ROOT_FILE_NODE_ID) {
      return c.json({ error: 'Cannot modify the root folder' }, 400);
    }

    const conflict = () => c.json({ error: 'Version conflict', entity: 'file', id }, 409);

    const existingRes = await findFileNode(id);
    if (!existingRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }
    const existing = existingRes.value;
    if (!existing) {
      return c.json({ error: 'File not found' }, 404);
    }
    // pending なファイルは一覧・検索に一度も出ないので widget からは到達しない（不可視のまま
    // リネーム/移動できる状態を作らない）。
    if (existing.value.kind === 'file' && existing.value.status === 'pending') {
      return c.json({ error: 'File not found' }, 404);
    }

    // parentId は形式（uuid）が正しいだけでは足りない —— 実在確認しないと到達不能な孤児行を作れる。
    const parent = await findParentFolder(parentId);
    if (!parent) {
      return c.json({ error: 'Parent folder not found' }, 404);
    }

    const to = { parentId, name };
    let next: Folder | ReadyFile;
    if (existing.value.kind === 'folder') {
      // フォルダの循環判定だけ祖先を辿る（ドメインは DB を触らないため repo に頼む）。
      const ancestorsRes = await findAncestorIds(parentId);
      if (!ancestorsRes.ok) {
        return c.json({ error: 'Destination is too deep' }, 400);
      }
      const relocated = relocateFolder(existing.value, to, { ancestorIds: ancestorsRes.value });
      if (!relocated.ok) {
        return c.json({ error: 'Cannot move a folder into itself or its own descendant' }, 400);
      }
      next = relocated.value;
    } else {
      next = relocateFile(existing.value, to);
    }

    const previousParentId = existing.value.parentId;
    const saved = await saveFileNode(next, expectedVersion, { previousParentId });
    if (!saved) {
      return conflict();
    }

    // name だけ変われば renamed、parentId だけなら moved、両方変われば moved に倒す
    // （移動の方が影響が大きい。ドメインはイベント名を知らない）。
    const action = previousParentId !== parentId ? 'file.moved' : 'file.renamed';
    audit(c, action, { target: { type: 'file', id }, detail: { name, parentId } });

    return c.json(toFileNodeResponse(saved));
  },
);
