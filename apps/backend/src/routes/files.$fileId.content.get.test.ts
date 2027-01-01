import { testClient } from 'hono/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb, testSession, withSession } from '../__tests__/support.ts';
import { clearFileNodes, seedFileNode } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

vi.mock('@icasu/object-storage', () => ({
  createDownloadUrl: vi.fn(async (key: string) => ({
    ok: true,
    value: { url: `https://example.test/download/${key}`, expiresIn: 60 },
  })),
}));

const client = testClient(
  withSession((await import('./files.$fileId.content.get.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { ROOT_FILE_NODE_ID, usersTable } = await import('@icasu/db/schema');
const { createDownloadUrl } = await import('@icasu/object-storage');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  vi.mocked(createDownloadUrl).mockClear();
});

describe('GET /files/:id/content', () => {
  it('returns a presigned URL for attachment', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file', contentType: 'text/plain' });

    const res = await client.files[':id'].content.$get({
      param: { id: file.id },
      query: { disposition: 'attachment' },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.url).toBe('string');
    expect(body.expiresIn).toBe(60);
  });

  it('honors inline for a whitelisted content-type', async () => {
    const file = await seedFileNode(db, {
      name: 'photo.png',
      kind: 'file',
      contentType: 'image/png',
    });

    await client.files[':id'].content.$get({
      param: { id: file.id },
      query: { disposition: 'inline' },
    });

    expect(createDownloadUrl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ disposition: 'inline' }),
    );
  });

  it('downgrades inline to attachment for a non-whitelisted content-type (e.g. HTML)', async () => {
    const file = await seedFileNode(db, {
      name: 'page.html',
      kind: 'file',
      contentType: 'text/html',
    });

    await client.files[':id'].content.$get({
      param: { id: file.id },
      query: { disposition: 'inline' },
    });

    expect(createDownloadUrl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ disposition: 'attachment' }),
    );
  });

  it('returns 404 for a pending (not yet uploaded) file', async () => {
    const pending = await seedFileNode(db, {
      name: 'uploading.bin',
      kind: 'file',
      status: 'pending',
      storageKey: 'files/x/uploading.bin',
      size: null,
      contentType: null,
    });

    const res = await client.files[':id'].content.$get({
      param: { id: pending.id },
      query: { disposition: 'attachment' },
    });

    expect(res.status).toBe(404);
  });

  it('returns 404 for the root row', async () => {
    const res = await client.files[':id'].content.$get({
      param: { id: ROOT_FILE_NODE_ID },
      query: { disposition: 'attachment' },
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent id', async () => {
    const res = await client.files[':id'].content.$get({
      param: { id: '11111111-1111-4111-8111-111111111111' },
      query: { disposition: 'attachment' },
    });
    expect(res.status).toBe(404);
  });
});
