import { randomUUID } from 'node:crypto';

import { zValidator } from '@hono/zod-validator';
import { createUploadUrl } from '@icasu/object-storage';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import type { PendingFile } from '../entities/file-node.ts';
import { createFolder, createUploadTarget } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import {
  addFileNode,
  findAncestorIds,
  findFileNodeByParentAndName,
  findParentFolder,
  reuseUploadTarget,
} from '../repositories/file-node-db-repo.ts';
import type { Persisted } from '../repositories/types.ts';
import {
  fileNodeInputSchema,
  toFileNodeResponse,
  toPendingFileResponse,
} from '../wire/file-node.ts';
import type { UploadTicketResponse } from '../wire/file-node.ts';

// フォルダ作成とアップロードの 3 段の① を kind で振り分ける単一 endpoint
// （docs/specs/file-storage.md「アップロードの 3 段」）。どちらも「行を親の下に置く」書き込みなので
// addFileNode が親フォルダ行の版を増分する。
export default new Hono().post(
  '/files',
  auth({ action: 'file:write' }),
  zValidator('json', fileNodeInputSchema),
  async (c) => {
    const input = c.req.valid('json');
    const userId = c.get('user').id;

    // DSQL は FK を張れないため参照整合性はアプリ層で担保する。無ければ 404（到達不能な孤児行を防ぐ）。
    const parent = await findParentFolder(input.parentId);
    if (!parent) {
      return c.json({ error: 'Parent folder not found' }, 404);
    }

    const existing = await findFileNodeByParentAndName(input.parentId, input.name);
    if (!existing.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }
    const existingNode = existing.value?.value ?? null;

    if (input.kind === 'folder') {
      if (existingNode) {
        return c.json({ error: 'File already exists' }, 409);
      }

      // 階層の深さを有界に保つ。上限を超えた深さの行を作らせないことで、サブツリー削除の再帰 CTE
      // が展開しきれない木（= 削除もリネームもできない行）が生まれるのを防ぐ。検証が folder だけ
      // でよいのは、file は子を持てず、階層をこれ以上深くしないため。
      const ancestorsRes = await findAncestorIds(input.parentId);
      if (!ancestorsRes.ok) {
        return c.json({ error: 'Parent folder is too deep' }, 400);
      }

      const folder = createFolder(
        { parentId: input.parentId, name: input.name, createdBy: userId },
        { id: randomUUID() },
      );
      const created = await addFileNode(folder);
      if (!created) {
        return c.json({ error: 'Version conflict', entity: 'file', id: input.parentId }, 409);
      }

      audit(c, 'file.created', {
        target: { type: 'file', id: created.value.id },
        detail: { name: input.name, parentId: input.parentId },
      });
      return c.json(toFileNodeResponse(created), 201);
    }

    // kind === 'file': アップロード開始。同じ (parentId, name) の pending 行があれば再利用する
    // （画面に出ていない行が unique 制約を占有し続け、上げ直しが名前重複 409 になる事故の手当て）。
    const storageKey = buildStorageKey(input.name);
    const reusable =
      existingNode?.kind === 'file' && existingNode.status === 'pending' ? existingNode : null;

    let pending: Persisted<PendingFile>;
    if (reusable) {
      const reused = await reuseUploadTarget(reusable.id, { storageKey });
      // 事前チェックと UPDATE の間に別クライアントの③が確定させた（もう pending ではない）等の
      // 稀な競合。同じ親フォルダへの書き込みなので 409 に倒す。
      if (!reused) {
        return c.json({ error: 'Version conflict', entity: 'file', id: input.parentId }, 409);
      }
      pending = reused;
    } else if (existingNode) {
      return c.json({ error: 'File already exists' }, 409);
    } else {
      const file = createUploadTarget(
        { parentId: input.parentId, name: input.name, createdBy: userId },
        { id: randomUUID(), storageKey },
      );
      const created = await addFileNode(file);
      if (!created) {
        return c.json({ error: 'Version conflict', entity: 'file', id: input.parentId }, 409);
      }
      pending = created;
    }

    const uploadRes = await createUploadUrl(storageKey, {
      contentType: input.contentType,
      contentLength: input.size,
    });
    if (!uploadRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }

    audit(c, 'file.created', {
      target: { type: 'file', id: pending.value.id },
      detail: { name: input.name, parentId: input.parentId },
    });

    const body: UploadTicketResponse = {
      file: toPendingFileResponse(pending),
      upload: { ...uploadRes.value, method: 'PUT' },
    };
    return c.json(body, 201);
  },
);

/** S3 のキーは論理位置から独立させる（リネーム/移動を DB のみで完結させるため。ADR 0007）。 */
function buildStorageKey(name: string): string {
  return `files/${randomUUID()}/${sanitizeForKey(name)}`;
}

function sanitizeForKey(name: string): string {
  return name.replace(/[^\w.-]/g, '_');
}
