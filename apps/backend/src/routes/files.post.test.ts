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

// 深さ上限（400）を実データで作るには 64 段の階層が必要なので、上限側を差し替える。初期値は本番の
// 既定を写しただけで、必要なテストだけが上書きする（詳細は repositories/file-node-limits.ts）。
const limits = vi.hoisted(() => ({ ancestorDepth: 64, subtreeSize: 500, subtreeDepth: 128 }));
vi.mock('../repositories/file-node-limits.ts', () => ({ fileNodeLimits: limits }));
const defaultLimits = { ...limits };

// createUploadUrl の呼び出し内容をテストごとに検証したいので vi.fn を個別に取り出す。
vi.mock('@icasu/object-storage', () => ({
  createUploadUrl: vi.fn(
    async (key: string, opts: { contentType: string; contentLength: number }) => ({
      ok: true,
      value: {
        url: `https://example.test/upload/${key}`,
        headers: { 'Content-Type': opts.contentType, 'Content-Length': String(opts.contentLength) },
        expiresIn: 300,
      },
    }),
  ),
}));

const client = testClient(withSession((await import('./files.post.ts')).default, testSession()));
const { db } = await import('@icasu/db/client');
const { fileNodesTable, usersTable, ROOT_FILE_NODE_ID } = await import('@icasu/db/schema');
const { createUploadUrl } = await import('@icasu/object-storage');

beforeAll(() => migrateTestDb(db));
// POST は file:write（admin 限定）なので、session ユーザーを admin として用意する。
beforeEach(() => seedSessionUser(db, 'admin'));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  vi.mocked(createUploadUrl).mockClear();
  Object.assign(limits, defaultLimits);
});

describe('POST /files (folder)', () => {
  it('creates a folder under the root by default', async () => {
    const res = await client.files.$post({
      json: { parentId: ROOT_FILE_NODE_ID, name: 'docs', kind: 'folder' },
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.kind).toBe('folder');
    expect(body.name).toBe('docs');
    expect((body.meta as Record<string, unknown>).version).toBe(1);
  });

  it('bumps the parent folder version when creating a child', async () => {
    const parent = await seedFileNode(db, { name: 'parent', kind: 'folder' });

    await client.files.$post({
      json: { parentId: parent.id, name: 'child', kind: 'folder' },
    });

    const [updatedParent] = await db.select().from(fileNodesTable).where(eqId(parent.id));
    expect(updatedParent?.version).toBe(parent.version + 1);
  });

  it('returns 404 when parentId does not reference an existing ready folder', async () => {
    const res = await client.files.$post({
      json: {
        parentId: '11111111-1111-4111-8111-111111111111',
        name: 'docs',
        kind: 'folder',
      },
    });

    expect(res.status).toBe(404);
  });

  it('returns 409 and creates nothing when the parent is deleted right after the check', async () => {
    const parent = await seedFileNode(db, { name: 'parent', kind: 'folder' });
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(async (run) => {
      await db.delete(fileNodesTable).where(eqId(parent.id));
      return transaction(run);
    });

    const res = await client.files.$post({
      json: { parentId: parent.id, name: 'child', kind: 'folder' },
    });

    expect(res.status).toBe(409);
    expect(await db.select().from(fileNodesTable).where(eqName('child'))).toHaveLength(0);
  });

  it('returns 409 when the name already exists in the same folder', async () => {
    await seedFileNode(db, { name: 'docs', kind: 'folder' });

    const res = await client.files.$post({
      json: { parentId: ROOT_FILE_NODE_ID, name: 'docs', kind: 'folder' },
    });

    expect(res.status).toBe(409);
  });

  it('returns 409 when DSQL aborts the creation as a data conflict (OC000)', async () => {
    const res = await withDsqlOccError(db, { table: fileNodesTable, code: 'OC000' }, () =>
      client.files.$post({ json: { parentId: ROOT_FILE_NODE_ID, name: 'docs', kind: 'folder' } }),
    );

    expect(res.status).toBe(409);
  });

  it('rejects names containing "/" or control characters with 400', async () => {
    const res = await client.files.$post({
      json: { parentId: ROOT_FILE_NODE_ID, name: 'a/b', kind: 'folder' },
    });
    expect(res.status).toBe(400);
  });

  it('rejects "." and ".." names with 400', async () => {
    const res = await client.files.$post({
      json: { parentId: ROOT_FILE_NODE_ID, name: '..', kind: 'folder' },
    });
    expect(res.status).toBe(400);
  });

  it('rejects creating a folder below the depth limit with 400', async () => {
    const parent = await seedFileNode(db, { name: 'level-0', kind: 'folder' });
    limits.ancestorDepth = 1;

    const res = await client.files.$post({
      json: { parentId: parent.id, name: 'level-1', kind: 'folder' },
    });

    expect(res.status).toBe(400);
    const [row] = await db.select().from(fileNodesTable).where(eqName('level-1'));
    expect(row).toBeUndefined();
  });

  // ファイルの書き込みは member にも開いている（file:write を持つ）。role ゲートそのものの
  // 検証は middleware/auth.test.ts の task:write 経路が担当する。
  it('lets a member create', async () => {
    await db.delete(usersTable);
    await seedSessionUser(db, 'member');

    const res = await client.files.$post({
      json: { parentId: ROOT_FILE_NODE_ID, name: 'docs', kind: 'folder' },
    });
    expect(res.status).toBe(201);
  });
});

describe('POST /files (file upload start)', () => {
  it('creates a pending row and returns a presigned PUT ticket', async () => {
    const res = await client.files.$post({
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'photo.png',
        kind: 'file',
        contentType: 'image/png',
        size: 1024,
      },
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    const file = body.file as Record<string, unknown>;
    expect(file.kind).toBe('file');
    expect(file.name).toBe('photo.png');
    const upload = body.upload as Record<string, unknown>;
    expect(upload.method).toBe('PUT');
    expect(typeof upload.url).toBe('string');
    expect(createUploadUrl).toHaveBeenCalledTimes(1);

    const [row] = await db.select().from(fileNodesTable).where(eqName('photo.png'));
    expect(row?.status).toBe('pending');
  });

  it('reuses an existing pending row for the same name and bumps its version', async () => {
    const pending = await seedFileNode(db, {
      name: 'video.mp4',
      kind: 'file',
      status: 'pending',
      storageKey: 'files/old/video.mp4',
      size: null,
      contentType: null,
    });

    const res = await client.files.$post({
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'video.mp4',
        kind: 'file',
        contentType: 'video/mp4',
        size: 2048,
      },
    });

    expect(res.status).toBe(201);
    const [row] = await db.select().from(fileNodesTable).where(eqId(pending.id));
    expect(row?.version).toBe(pending.version + 1);
    expect(row?.storageKey).not.toBe('files/old/video.mp4');
  });

  it('returns 409 when DSQL aborts reusing a pending row as a data conflict (OC000)', async () => {
    await seedFileNode(db, {
      name: 'video.mp4',
      kind: 'file',
      status: 'pending',
      size: null,
      contentType: null,
    });

    const res = await withDsqlOccError(db, { table: fileNodesTable, code: 'OC000' }, () =>
      client.files.$post({
        json: {
          parentId: ROOT_FILE_NODE_ID,
          name: 'video.mp4',
          kind: 'file',
          size: 10,
          contentType: 'video/mp4',
        },
      }),
    );

    expect(res.status).toBe(409);
    expect(createUploadUrl).not.toHaveBeenCalled();
  });

  it('returns 409 when a ready file already has that name', async () => {
    await seedFileNode(db, { name: 'existing.txt', kind: 'file' });

    const res = await client.files.$post({
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'existing.txt',
        kind: 'file',
        contentType: 'text/plain',
        size: 10,
      },
    });
    expect(res.status).toBe(409);
  });

  it('does not apply the depth limit to files (a file cannot deepen the hierarchy)', async () => {
    const parent = await seedFileNode(db, { name: 'level-0', kind: 'folder' });
    limits.ancestorDepth = 1;

    const res = await client.files.$post({
      json: {
        parentId: parent.id,
        name: 'leaf.txt',
        kind: 'file',
        contentType: 'text/plain',
        size: 10,
      },
    });

    expect(res.status).toBe(201);
  });

  it('rejects a size over the 100MB limit with 400', async () => {
    const res = await client.files.$post({
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'huge.bin',
        kind: 'file',
        contentType: 'application/octet-stream',
        size: 100 * 1024 * 1024 + 1,
      },
    });
    expect(res.status).toBe(400);
    expect(createUploadUrl).not.toHaveBeenCalled();
  });

  it('rejects a malformed contentType with 400', async () => {
    const res = await client.files.$post({
      json: {
        parentId: ROOT_FILE_NODE_ID,
        name: 'huge.bin',
        kind: 'file',
        contentType: 'not-a-media-type',
        size: 10,
      },
    });
    expect(res.status).toBe(400);
  });
});

function eqId(id: string) {
  return eq(fileNodesTable.id, id);
}

function eqName(name: string) {
  return eq(fileNodesTable.name, name);
}
