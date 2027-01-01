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

// 深すぎる移動先（400）を実データで作るには 64 段の階層が必要なので、上限側を差し替える。初期値は
// 本番の既定を写しただけで、必要なテストだけが上書きする（詳細は repositories/file-node-limits.ts）。
const limits = vi.hoisted(() => ({ ancestorDepth: 64, subtreeSize: 500, subtreeDepth: 128 }));
vi.mock('../repositories/file-node-limits.ts', () => ({ fileNodeLimits: limits }));
const defaultLimits = { ...limits };

const client = testClient(
  withSession((await import('./files.$fileId.put.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { fileNodesTable, usersTable, ROOT_FILE_NODE_ID } = await import('@icasu/db/schema');

beforeAll(() => migrateTestDb(db));
beforeEach(() => seedSessionUser(db, 'admin'));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  Object.assign(limits, defaultLimits);
});

function rowById(id: string) {
  return db
    .select()
    .from(fileNodesTable)
    .where(eq(fileNodesTable.id, id))
    .then((rows) => rows[0]);
}

describe('PUT /files/:id — rename / move', () => {
  it('renames a file within the same folder and bumps its version only', async () => {
    const file = await seedFileNode(db, { name: 'old.txt', kind: 'file' });

    const res = await client.files[':id'].$put({
      param: { id: file.id },
      json: { parentId: ROOT_FILE_NODE_ID, name: 'new.txt', expectedVersion: file.version },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('new.txt');
    const meta = body.meta as Record<string, unknown>;
    expect(meta.version).toBe(file.version + 1);
  });

  it('allows renaming the same file twice in a row (version write-back)', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const first = await client.files[':id'].$put({
      param: { id: file.id },
      json: { parentId: ROOT_FILE_NODE_ID, name: 'b.txt', expectedVersion: file.version },
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { meta: { version: number } };

    const second = await client.files[':id'].$put({
      param: { id: file.id },
      json: { parentId: ROOT_FILE_NODE_ID, name: 'c.txt', expectedVersion: firstBody.meta.version },
    });
    expect(second.status).toBe(200);
  });

  it('moves a folder to a new parent and bumps the destination parent version', async () => {
    const destination = await seedFileNode(db, { name: 'destination', kind: 'folder' });
    const moved = await seedFileNode(db, { name: 'moved', kind: 'folder' });

    const res = await client.files[':id'].$put({
      param: { id: moved.id },
      json: { parentId: destination.id, name: 'moved', expectedVersion: moved.version },
    });

    expect(res.status).toBe(200);
    const destRow = await rowById(destination.id);
    expect(destRow?.version).toBe(destination.version + 1);
  });

  it('moving/renaming a folder does not touch its descendants', async () => {
    const folder = await seedFileNode(db, { name: 'parent', kind: 'folder' });
    const child = await seedFileNode(db, { name: 'child.txt', kind: 'file', parentId: folder.id });

    await client.files[':id'].$put({
      param: { id: folder.id },
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'renamed-parent',
        expectedVersion: folder.version,
      },
    });

    const childRow = await rowById(child.id);
    expect(childRow?.version).toBe(child.version);
    expect(childRow?.updatedAt.getTime()).toBe(child.updatedAt.getTime());
  });

  it('rejects moving a folder into itself with 400', async () => {
    const folder = await seedFileNode(db, { name: 'self', kind: 'folder' });

    const res = await client.files[':id'].$put({
      param: { id: folder.id },
      json: { parentId: folder.id, name: 'self', expectedVersion: folder.version },
    });

    expect(res.status).toBe(400);
  });

  it('rejects moving a folder into its own descendant with 400', async () => {
    const grandparent = await seedFileNode(db, { name: 'grandparent', kind: 'folder' });
    const parent = await seedFileNode(db, {
      name: 'parent',
      kind: 'folder',
      parentId: grandparent.id,
    });
    const child = await seedFileNode(db, { name: 'child', kind: 'folder', parentId: parent.id });

    const res = await client.files[':id'].$put({
      param: { id: grandparent.id },
      json: { parentId: child.id, name: 'grandparent', expectedVersion: grandparent.version },
    });

    expect(res.status).toBe(400);
  });

  it('returns 409 on a stale expectedVersion and leaves the row untouched', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file', version: 3 });

    const res = await client.files[':id'].$put({
      param: { id: file.id },
      json: { parentId: ROOT_FILE_NODE_ID, name: 'b.txt', expectedVersion: 1 },
    });

    expect(res.status).toBe(409);
    const row = await rowById(file.id);
    expect(row?.name).toBe('a.txt');
    expect(row?.version).toBe(3);
  });

  it('returns 409 when DSQL aborts the move as a data conflict (OC000)', async () => {
    const destination = await seedFileNode(db, { name: 'destination', kind: 'folder' });
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const res = await withDsqlOccError(db, { table: fileNodesTable, code: 'OC000' }, () =>
      client.files[':id'].$put({
        param: { id: file.id },
        json: { parentId: destination.id, name: 'a.txt', expectedVersion: file.version },
      }),
    );

    expect(res.status).toBe(409);
    expect((await rowById(file.id))?.parentId).toBe(ROOT_FILE_NODE_ID);
  });

  it('rejects a destination deeper than the ancestor-walk limit with 400', async () => {
    const level0 = await seedFileNode(db, { name: 'level-0', kind: 'folder' });
    const level1 = await seedFileNode(db, {
      name: 'level-1',
      kind: 'folder',
      parentId: level0.id,
    });
    const moved = await seedFileNode(db, { name: 'moved', kind: 'folder' });
    // level1 の祖先を辿るとルート行の手前で上限に達する（＝循環判定を完了できない）。
    limits.ancestorDepth = 1;

    const res = await client.files[':id'].$put({
      param: { id: moved.id },
      json: { parentId: level1.id, name: 'moved', expectedVersion: moved.version },
    });

    expect(res.status).toBe(400);
    expect((await rowById(moved.id))?.parentId).toBe(ROOT_FILE_NODE_ID);
  });

  it('returns 404 when the destination parentId does not exist', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const res = await client.files[':id'].$put({
      param: { id: file.id },
      json: {
        parentId: '11111111-1111-4111-8111-111111111111',
        name: 'a.txt',
        expectedVersion: file.version,
      },
    });

    expect(res.status).toBe(404);
  });

  it('returns 409 and keeps the row when the destination is deleted right after the check', async () => {
    const destination = await seedFileNode(db, { name: 'destination', kind: 'folder' });
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(async (run) => {
      await db.delete(fileNodesTable).where(eq(fileNodesTable.id, destination.id));
      return transaction(run);
    });

    const res = await client.files[':id'].$put({
      param: { id: file.id },
      json: { parentId: destination.id, name: 'a.txt', expectedVersion: file.version },
    });

    expect(res.status).toBe(409);
    expect(await rowById(file.id)).toEqual(file);
  });

  it('returns 400 when targeting the root row', async () => {
    const res = await client.files[':id'].$put({
      param: { id: ROOT_FILE_NODE_ID },
      json: { parentId: ROOT_FILE_NODE_ID, name: 'root', expectedVersion: 1 },
    });

    expect(res.status).toBe(400);
  });

  it('rejects a body without expectedVersion with 400', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const res = await client.files[':id'].$put({
      param: { id: file.id },
      // 版の欠如は型契約にも反する。zValidator の 400 を確かめるため json だけ型を外す。
      json: { parentId: ROOT_FILE_NODE_ID, name: 'b.txt' } as never,
    });

    expect(res.status).toBe(400);
  });
});
