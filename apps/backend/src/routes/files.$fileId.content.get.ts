import { zValidator } from '@hono/zod-validator';
import { createDownloadUrl } from '@icasu/object-storage';
import { Hono } from 'hono';

import { audit } from '../audit.ts';
import { auth } from '../middleware/auth.ts';
import { findFileNode } from '../repositories/file-node-db-repo.ts';
import type { ContentUrlResponse } from '../wire/file-node.ts';
import {
  fileNodeContentQuerySchema,
  fileNodeIdParamSchema,
  resolveDisposition,
} from '../wire/file-node.ts';

// presigned GET を発行する（ダウンロード / プレビュー共用）。ダウンロード / プレビューの実体は
// このブラウザ ⇄ S3 の直リンクで完結し、API はこの endpoint を経由しない（ADR 0002）。
export default new Hono().get(
  '/files/:id/content',
  auth({ action: 'file:read' }),
  zValidator('param', fileNodeIdParamSchema),
  zValidator('query', fileNodeContentQuerySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { disposition: requested } = c.req.valid('query');

    const existingRes = await findFileNode(id);
    if (!existingRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }
    const existing = existingRes.value;
    if (!existing || existing.value.kind !== 'file' || existing.value.status !== 'ready') {
      return c.json({ error: 'File not found' }, 404);
    }

    // inline を要求できるのはホワイトリスト内の content-type だけ。ここがこの判断の唯一の門番
    // （フロント側の分岐は往復を減らす UX 最適化であって security boundary ではない）。
    const disposition = resolveDisposition(requested, existing.value.contentType);
    const urlRes = await createDownloadUrl(existing.value.storageKey, {
      filename: existing.value.name,
      disposition,
    });
    if (!urlRes.ok) {
      return c.json({ error: 'internal server error' }, 500);
    }

    // GET は記録しないのが既定（logs.md）だが、presigned URL がこのアプリで唯一のファイル
    // アクセス証跡になるため attachment のときだけ例外的に記録する（inline プレビューは記録
    // しない。ADR 0008）。
    if (disposition === 'attachment') {
      audit(c, 'file.url_issued', {
        target: { type: 'file', id },
        detail: { name: existing.value.name, parentId: existing.value.parentId },
      });
    }

    const body: ContentUrlResponse = urlRes.value;
    return c.json(body);
  },
);
