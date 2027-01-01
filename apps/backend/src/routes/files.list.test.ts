import { testClient } from 'hono/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb, testSession, withSession } from '../__tests__/support.ts';
import { clearFileNodes, seedFileNode } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

const client = testClient(withSession((await import('./files.list.ts')).default, testSession()));
const { db } = await import('@icasu/db/client');
const { ROOT_FILE_NODE_ID, usersTable } = await import('@icasu/db/schema');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
});

describe('GET /files', () => {
  it('returns only ready children of the given parent', async () => {
    await seedFileNode(db, { name: 'a-folder', kind: 'folder' });
    await seedFileNode(db, { name: 'b-file', kind: 'file' });
    await seedFileNode(db, {
      name: 'pending-file',
      kind: 'file',
      status: 'pending',
      storageKey: 'files/pending/x',
      size: null,
      contentType: null,
    });

    const res = await client.files.$get({ query: { parentId: ROOT_FILE_NODE_ID } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body.map((n) => n.name)).toEqual(['a-folder', 'b-file']);
  });

  // ルートも例外にせず uuid で指す（クライアントは GET /me の rootFileNodeId から得る）。
  it('rejects a missing parentId with 400', async () => {
    const res = await client.files.$get({ query: {} as never });

    expect(res.status).toBe(400);
  });

  it('returns children of the given folder only', async () => {
    const folder = await seedFileNode(db, { name: 'sub', kind: 'folder' });
    await seedFileNode(db, { name: 'nested', kind: 'file', parentId: folder.id });
    await seedFileNode(db, { name: 'sibling-at-root', kind: 'file' });

    const res = await client.files.$get({ query: { parentId: folder.id } });
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body.map((n) => n.name)).toEqual(['nested']);
  });

  it('never includes the root row itself', async () => {
    const res = await client.files.$get({ query: { parentId: ROOT_FILE_NODE_ID } });
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body.some((n) => n.id === ROOT_FILE_NODE_ID)).toBe(false);
  });

  it('returns a wire shape without a pending/status field, folders without size', async () => {
    await seedFileNode(db, { name: 'folder', kind: 'folder' });
    await seedFileNode(db, { name: 'file.txt', kind: 'file', size: 42, contentType: 'text/plain' });

    const res = await client.files.$get({ query: { parentId: ROOT_FILE_NODE_ID } });
    const body = (await res.json()) as Record<string, unknown>[];
    const folder = body.find((n) => n.name === 'folder');
    const file = body.find((n) => n.name === 'file.txt');
    expect(folder?.status).toBeUndefined();
    expect(file?.size).toBe(42);
    expect(file?.contentType).toBe('text/plain');
    expect(file?.meta).toBeDefined();
    expect((file?.meta as Record<string, unknown> | undefined)?.version).toBe(1);
  });
});
