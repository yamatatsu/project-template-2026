import { zValidator } from '@hono/zod-validator';
import { headObject } from '@icasu/object-storage';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { markUploaded } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import {
  findFileNode,
  removeFileNodeIfVersionMatches,
  saveFileNode,
} from '../repositories/file-node-db-repo.ts';
import {
  fileNodeIdParamSchema,
  fileNodeUploadedInputSchema,
  toFileNodeResponse,
} from '../wire/file-node.ts';

// アップロードの 3 段の③（docs/specs/file-storage.md）—— ② の完了をクライアントから受け取り、
// ①で作った行を「一覧・検索に出る」状態へ確定させる。② はブラウザ→S3 の直 PUT でバイトが BFF を
// 経由しないため、サーバがアップロードの成否と実バイト数を知る機会はこの endpoint しかない。
export default new Hono().post(
  '/files/:id/uploaded',
  auth({ action: 'file:write' }),
  zValidator('param', fileNodeIdParamSchema),
  zValidator('json', fileNodeUploadedInputSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { expectedVersion } = c.req.valid('json');

    const conflict = () => c.json({ error: 'Version conflict', entity: 'file', id }, 409);

    const existingRes = await findFileNode(id);
    if (!existingRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }
    const existing = existingRes.value;
    if (!existing || existing.value.kind !== 'file') {
      return c.json({ error: 'File not found' }, 404);
    }
    // markUploaded は PendingFile しか受け取らないので、ready への再確定はここで弾く
    // （二重確定を 409 にするのは HTTP の都合であって不変条件ではないのでルート層が持つ）。
    // 行は実在するので 404 ではなく 409。
    if (existing.value.status !== 'pending') {
      return conflict();
    }

    // ここより後は破壊的（HeadObject が空なら DB 行を消す）なので、その前に版の一致を確かめる
    // （不一致なら行を残したまま 409。旧チケットを持つ生存クライアントが他人の進行中アップロード
    // の行を消せてしまうのを防ぐ）。
    if (existing.version !== expectedVersion) {
      return conflict();
    }

    const headRes = await headObject(existing.value.storageKey);
    if (!headRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }
    if (headRes.value === null) {
      // ②（ブラウザ→S3 の PUT）が失敗している。宙ぶらりんの pending 行を残さない。
      await removeFileNodeIfVersionMatches(id, expectedVersion);
      return c.json({ error: 'Upload not found. Please upload again.' }, 409);
    }

    // size はクライアントの申告を信じず、HeadObject が返した実バイト数で上書きする。
    // contentType は① でクライアントの申告を署名に固定しているため通常必ず埋まるが、S3 互換実装が
    // 省略する可能性を考慮しフォールバックを持つ。
    const { size, contentType } = headRes.value;
    const ready = markUploaded(existing.value, {
      size,
      contentType: contentType ?? 'application/octet-stream',
    });
    const saved = await saveFileNode(ready, expectedVersion, { previousParentId: ready.parentId });
    if (!saved) {
      return conflict();
    }

    audit(c, 'file.uploaded', {
      target: { type: 'file', id },
      detail: { name: ready.name, parentId: ready.parentId },
    });
    return c.json(toFileNodeResponse(saved));
  },
);
