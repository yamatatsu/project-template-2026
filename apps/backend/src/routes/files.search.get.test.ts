import { testClient } from 'hono/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb, testSession, withSession } from '../__tests__/support.ts';
import { clearFileNodes, seedFileNode } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

const client = testClient(
  withSession((await import('./files.search.get.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { usersTable } = await import('@icasu/db/schema');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
});

describe('GET /files/search', () => {
  it('finds hits below folders that were never lazily loaded and attaches the correct path', async () => {
    const a = await seedFileNode(db, { name: 'A', kind: 'folder' });
    const b = await seedFileNode(db, { name: 'B', kind: 'folder', parentId: a.id });
    await seedFileNode(db, { name: 'target.txt', kind: 'file', parentId: b.id });

    const res = await client.files.search.$get({ query: { q: 'target' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body).toHaveLength(1);
    expect(body[0]?.name).toBe('target.txt');
    expect(body[0]?.path).toBe('/A/B/target.txt');
  });

  it('excludes pending files from results', async () => {
    await seedFileNode(db, {
      name: 'target-pending.txt',
      kind: 'file',
      status: 'pending',
      storageKey: 'files/pending/x',
      size: null,
      contentType: null,
    });

    const res = await client.files.search.$get({ query: { q: 'target' } });
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body).toHaveLength(0);
  });

  it('matches by partial, case-insensitive name', async () => {
    await seedFileNode(db, { name: 'Report-2026.pdf', kind: 'file' });

    const res = await client.files.search.$get({ query: { q: 'report' } });
    const body = (await res.json()) as Record<string, unknown>[];
    expect(body.map((n) => n.name)).toEqual(['Report-2026.pdf']);
  });
});
