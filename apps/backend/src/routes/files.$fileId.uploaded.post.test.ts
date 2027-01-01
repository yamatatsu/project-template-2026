import { eq } from 'drizzle-orm';
import { testClient } from 'hono/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import {
  migrateTestDb,
  seedSessionUser,
  testSession,
  withDsqlOccError,
  withSession,
} from '../__tests__/support.ts';
import { clearFileNodes, seedFileNode } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

vi.mock('@icasu/object-storage', () => ({
  headObject: vi.fn(async () => ({ ok: true, value: null })),
}));

const client = testClient(
  withSession((await import('./files.$fileId.uploaded.post.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { fileNodesTable, ROOT_FILE_NODE_ID, usersTable } = await import('@icasu/db/schema');
const { headObject } = await import('@icasu/object-storage');

beforeAll(() => migrateTestDb(db));
beforeEach(() => seedSessionUser(db, 'admin'));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  vi.mocked(headObject).mockReset();
});

async function seedPending(overrides: Partial<Parameters<typeof seedFileNode>[1]> = {}) {
  return seedFileNode(db, {
    name: 'video.mp4',
    kind: 'file',
    status: 'pending',
    storageKey: 'files/x/video.mp4',
    size: null,
    contentType: null,
    ...overrides,
  });
}

describe('POST /files/:id/uploaded', () => {
  it('confirms the upload and overwrites size/contentType with HeadObject values', async () => {
    const pending = await seedPending();
    vi.mocked(headObject).mockResolvedValueOnce({
      ok: true,
      value: { size: 999, contentType: 'video/mp4' },
    });

    const res = await client.files[':id'].uploaded.$post({
      param: { id: pending.id },
      json: { expectedVersion: pending.version },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.kind).toBe('file');
    expect(body.size).toBe(999);
    expect(body.contentType).toBe('video/mp4');
    const meta = body.meta as Record<string, unknown>;
    expect(meta.version).toBe(pending.version + 1);

    const [row] = await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, pending.id));
    expect(row?.status).toBe('ready');
    expect(row?.size).toBe(999);
  });

  it('deletes the row and returns 409 when HeadObject finds nothing (upload never completed)', async () => {
    const pending = await seedPending();
    vi.mocked(headObject).mockResolvedValueOnce({ ok: true, value: null });

    const res = await client.files[':id'].uploaded.$post({
      param: { id: pending.id },
      json: { expectedVersion: pending.version },
    });

    expect(res.status).toBe(409);
    const [row] = await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, pending.id));
    expect(row).toBeUndefined();
  });

  it.each([
    { name: 'confirming', head: { size: 999, contentType: 'video/mp4' } },
    { name: 'cleaning up a failed upload', head: null },
  ])('returns 409 when DSQL aborts $name as a data conflict (OC000)', async ({ head }) => {
    const pending = await seedPending();
    vi.mocked(headObject).mockResolvedValueOnce({ ok: true, value: head });

    const res = await withDsqlOccError(db, { table: fileNodesTable, code: 'OC000' }, () =>
      client.files[':id'].uploaded.$post({
        param: { id: pending.id },
        json: { expectedVersion: pending.version },
      }),
    );

    expect(res.status).toBe(409);
  });

  it('returns 409 on stale expectedVersion and leaves the row untouched (does not call HeadObject)', async () => {
    const pending = await seedPending({ version: 2 });

    const res = await client.files[':id'].uploaded.$post({
      param: { id: pending.id },
      json: { expectedVersion: 1 },
    });

    expect(res.status).toBe(409);
    expect(headObject).not.toHaveBeenCalled();
    const [row] = await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, pending.id));
    expect(row?.version).toBe(2);
    expect(row?.status).toBe('pending');
  });

  it('returns 409 when the file is already ready (double confirmation)', async () => {
    const ready = await seedFileNode(db, { name: 'done.txt', kind: 'file' });

    const res = await client.files[':id'].uploaded.$post({
      param: { id: ready.id },
      json: { expectedVersion: ready.version },
    });

    expect(res.status).toBe(409);
  });

  it('returns 404 for the root row', async () => {
    const res = await client.files[':id'].uploaded.$post({
      param: { id: ROOT_FILE_NODE_ID },
      json: { expectedVersion: 1 },
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent id', async () => {
    const res = await client.files[':id'].uploaded.$post({
      param: { id: '11111111-1111-4111-8111-111111111111' },
      json: { expectedVersion: 1 },
    });
    expect(res.status).toBe(404);
  });
});
