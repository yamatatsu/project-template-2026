import { randomUUID } from 'node:crypto';

import { eq, inArray, ne, type SQL } from 'drizzle-orm';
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
  deleteObjects: vi.fn(async () => ({ ok: true, value: undefined })),
}));

// 上限超過（400）を実データで作るには 501 行必要なので、上限側を差し替える。初期値は本番の既定を
// 写しただけで、必要なテストだけが上書きする（詳細は repositories/file-node-limits.ts）。
const limits = vi.hoisted(() => ({ ancestorDepth: 64, subtreeSize: 500, subtreeDepth: 128 }));
vi.mock('../repositories/file-node-limits.ts', () => ({ fileNodeLimits: limits }));
const defaultLimits = { ...limits };

const client = testClient(
  withSession((await import('./files.$fileId.delete.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { fileNodesTable, usersTable, ROOT_FILE_NODE_ID } = await import('@icasu/db/schema');
const { deleteObjects } = await import('@icasu/object-storage');

beforeAll(() => migrateTestDb(db));
beforeEach(() => seedSessionUser(db, 'admin'));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  vi.mocked(deleteObjects).mockClear();
  Object.assign(limits, defaultLimits);
});

describe('DELETE /files/:id', () => {
  it('deletes a single ready file and its S3 object', async () => {
    const file = await seedFileNode(db, {
      name: 'a.txt',
      kind: 'file',
      storageKey: 'files/a/a.txt',
    });

    const res = await client.files[':id'].$delete({ param: { id: file.id } });

    expect(res.status).toBe(200);
    const [row] = await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, file.id));
    expect(row).toBeUndefined();
    expect(deleteObjects).toHaveBeenCalledWith(['files/a/a.txt']);
  });

  it('deletes a folder together with all of its descendants', async () => {
    const folder = await seedFileNode(db, { name: 'parent', kind: 'folder' });
    const child = await seedFileNode(db, { name: 'child', kind: 'folder', parentId: folder.id });
    const grandchild = await seedFileNode(db, {
      name: 'grandchild.txt',
      kind: 'file',
      parentId: child.id,
      storageKey: 'files/g/grandchild.txt',
    });

    const res = await client.files[':id'].$delete({ param: { id: folder.id } });

    expect(res.status).toBe(200);
    const rows = await db
      .select()
      .from(fileNodesTable)
      .where(eq(fileNodesTable.parentId, folder.id));
    expect(rows).toHaveLength(0);
    const remaining = await db
      .select()
      .from(fileNodesTable)
      .where(inArray(fileNodesTable.id, [folder.id, child.id, grandchild.id]));
    expect(remaining).toHaveLength(0);
    expect(deleteObjects).toHaveBeenCalledWith(['files/g/grandchild.txt']);
  });

  it('does not include folders (no storageKey) in the S3 delete list', async () => {
    const folder = await seedFileNode(db, { name: 'empty-folder', kind: 'folder' });

    await client.files[':id'].$delete({ param: { id: folder.id } });

    expect(deleteObjects).toHaveBeenCalledWith([]);
  });

  it('returns 400 without deleting anything when the subtree exceeds the limit', async () => {
    const folder = await seedFileNode(db, { name: 'big', kind: 'folder' });
    await seedFileNode(db, { name: 'a.txt', kind: 'file', parentId: folder.id });
    limits.subtreeSize = 1;

    const res = await client.files[':id'].$delete({ param: { id: folder.id } });

    expect(res.status).toBe(400);
    const [row] = await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, folder.id));
    expect(row).toBeDefined();
    // DB を消さなかった以上、S3 の実体も消してはいけない。
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it('returns 400 without deleting anything when the subtree is deeper than the CTE limit', async () => {
    const parent = await seedFileNode(db, { name: 'level-0', kind: 'folder' });
    const child = await seedFileNode(db, { name: 'level-1', kind: 'folder', parentId: parent.id });
    await seedFileNode(db, { name: 'level-2', kind: 'folder', parentId: child.id });
    limits.subtreeDepth = 1;

    const res = await client.files[':id'].$delete({ param: { id: parent.id } });

    expect(res.status).toBe(400);
    const remaining = await db
      .select()
      .from(fileNodesTable)
      .where(ne(fileNodesTable.id, ROOT_FILE_NODE_ID));
    expect(remaining).toHaveLength(3);
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it('returns 409 and keeps the S3 object when DSQL aborts the delete as a data conflict (OC000)', async () => {
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const res = await withDsqlOccError(db, { table: fileNodesTable, code: 'OC000' }, () =>
      client.files[':id'].$delete({ param: { id: file.id } }),
    );

    expect(res.status).toBe(409);
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it('returns 409 and deletes nothing when a child is added after the descendants are collected', async () => {
    const folder = await seedFileNode(db, { name: 'parent', kind: 'folder' });
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce((run) =>
      transaction(async (tx) => {
        const execute = tx.execute.bind(tx);
        vi.spyOn(tx, 'execute').mockImplementationOnce((async (query: SQL) => {
          const collected = await execute(query);
          await tx.insert(fileNodesTable).values({
            ...folder,
            id: randomUUID(),
            parentId: folder.id,
            name: 'late',
          });
          return collected;
        }) as never);
        return run(tx);
      }),
    );

    const res = await client.files[':id'].$delete({ param: { id: folder.id } });

    expect(res.status).toBe(409);
    expect(
      await db.select().from(fileNodesTable).where(eq(fileNodesTable.id, folder.id)),
    ).toHaveLength(1);
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it('returns 404 for a non-existent id', async () => {
    const res = await client.files[':id'].$delete({
      param: { id: '11111111-1111-4111-8111-111111111111' },
    });
    expect(res.status).toBe(404);
  });

  it('returns 400 when targeting the root row', async () => {
    const res = await client.files[':id'].$delete({ param: { id: ROOT_FILE_NODE_ID } });
    expect(res.status).toBe(400);
  });

  // ファイルの書き込みは member にも開いている（file:write を持つ）。role ゲートそのものの
  // 検証は middleware/auth.test.ts の task:write 経路が担当する。
  it('lets a member delete', async () => {
    await db.delete(usersTable);
    await seedSessionUser(db, 'member');
    const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

    const res = await client.files[':id'].$delete({ param: { id: file.id } });
    expect(res.status).toBe(200);
  });
});
