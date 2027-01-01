import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import type { FileNodeRow } from '@icasu/db/schema';
import { eq, ne } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb } from '../__tests__/support.ts';
import { createFolder } from '../entities/file-node.ts';
import { clearFileNodes, seedCreator, seedFileNode } from '../routes/__tests__/seed.ts';
import {
  addFileNode,
  findAncestorIds,
  removeFileNodeSubtree,
  reuseUploadTarget,
  rowToFileNode,
  saveFileNode,
} from './file-node-db-repo.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

// 上限に達したときの振る舞いを見るために、可変オブジェクトへ差し替える（本番の値のままだと
// 501 行のサブツリーや深さ 64 の階層を組む必要があり、テストとして現実的でない）。初期値は本番の
// 既定を写しただけで、各テストが必要な値に上書きする。
const limits = vi.hoisted(() => ({ ancestorDepth: 64, subtreeSize: 500, subtreeDepth: 128 }));
vi.mock('./file-node-limits.ts', () => ({ fileNodeLimits: limits }));
const defaultLimits = { ...limits };

const { db } = await import('@icasu/db/client');
const { fileNodesTable, ROOT_FILE_NODE_ID, usersTable } = await import('@icasu/db/schema');

const now = new Date('2026-01-01T00:00:00.000Z');

// rowToFileNode は純粋関数だが、以下の describe は「述語や制約が実際の SQL で効いているか」を
// 見るためのものなので、PGlite に実マイグレーション（unique / check 制約とルート行）を適用する。
beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(usersTable);
  Object.assign(limits, defaultLimits);
});

function baseRow(overrides: Partial<FileNodeRow> = {}): FileNodeRow {
  return {
    id: 'id-1',
    parentId: 'parent-1',
    name: 'a',
    kind: 'folder',
    status: 'ready',
    storageKey: null,
    size: null,
    contentType: null,
    createdBy: 'user-1',
    createdAt: now,
    updatedAt: now,
    version: 1,
    ...overrides,
  };
}

describe('rowToFileNode', () => {
  it('parses a folder row into Folder', () => {
    const res = rowToFileNode(baseRow());
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toEqual({
      kind: 'folder',
      id: 'id-1',
      parentId: 'parent-1',
      name: 'a',
      createdBy: 'user-1',
    });
  });

  it('parses a pending file row into PendingFile', () => {
    const res = rowToFileNode(
      baseRow({ kind: 'file', status: 'pending', storageKey: 'files/id-1/a' }),
    );
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toEqual({
      kind: 'file',
      status: 'pending',
      id: 'id-1',
      parentId: 'parent-1',
      name: 'a',
      createdBy: 'user-1',
      storageKey: 'files/id-1/a',
    });
  });

  it('parses a ready file row into ReadyFile', () => {
    const res = rowToFileNode(
      baseRow({
        kind: 'file',
        status: 'ready',
        storageKey: 'files/id-1/a',
        size: 10,
        contentType: 'text/plain',
      }),
    );
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toEqual({
      kind: 'file',
      status: 'ready',
      id: 'id-1',
      parentId: 'parent-1',
      name: 'a',
      createdBy: 'user-1',
      storageKey: 'files/id-1/a',
      size: 10,
      contentType: 'text/plain',
    });
  });

  it('rejects a folder row that has a storageKey (check 制約をすり抜けた不整合)', () => {
    const res = rowToFileNode(baseRow({ storageKey: 'should-be-null' }));
    expect(res).toEqual({ ok: false, error: { type: 'inconsistent-row', id: 'id-1' } });
  });

  it('rejects a pending file row missing storageKey', () => {
    const res = rowToFileNode(baseRow({ kind: 'file', status: 'pending', storageKey: null }));
    expect(res.ok).toBe(false);
  });

  it('rejects a row without a creator', () => {
    expect(rowToFileNode(baseRow({ createdBy: null })).ok).toBe(false);
  });

  it('rejects a ready file row missing size/contentType', () => {
    const res = rowToFileNode(
      baseRow({ kind: 'file', status: 'ready', storageKey: 'files/id-1/a', size: null }),
    );
    expect(res.ok).toBe(false);
  });
});

// UPDATE の述語に kind/status を畳み込んだこと自体を検証する。ルート経由では、ルート側の事前
// チェックが先に 409 を返すため 0 行になる分岐に到達できない（＝述語を外しても routes のテストは
// 緑のまま通ってしまう）ので、repo を直接叩く。
describe('reuseUploadTarget', () => {
  it('pending なファイルの storageKey を差し替えて版を増分する', async () => {
    const pending = await seedPendingFile('a.bin', 'files/old/a.bin');

    const reused = await reuseUploadTarget(pending.id, { storageKey: 'files/new/a.bin' });

    expect(reused?.value.storageKey).toBe('files/new/a.bin');
    expect(reused?.version).toBe(pending.version + 1);
  });

  it('ready なファイルには null を返し、アップロード済み実体への storageKey を上書きしない', async () => {
    const ready = await seedFileNode(db, {
      name: 'a.bin',
      kind: 'file',
      storageKey: 'files/uploaded/a.bin',
    });

    const reused = await reuseUploadTarget(ready.id, { storageKey: 'files/new/a.bin' });

    expect(reused).toBeNull();
    const row = await rowById(ready.id);
    expect(row?.storageKey).toBe('files/uploaded/a.bin');
    expect(row?.version).toBe(ready.version);
  });

  it('folder には null を返す', async () => {
    const folder = await seedFileNode(db, { name: 'dir', kind: 'folder' });

    expect(await reuseUploadTarget(folder.id, { storageKey: 'files/new/dir' })).toBeNull();
  });
});

// conflict を null に写す catch 経路は、実際のドライバのエラー形（drizzle が DrizzleQueryError で
// 包み、code を持つ生エラーは .cause に入る）に依存する。手作りのエラーオブジェクトを使う
// shared/index.test.ts では、その前提そのものは検証できないため、ここで本物のクエリを失敗させる。
describe('addFileNode', () => {
  it('同じ (parentId, name) への重複 insert は null を返す（unique 違反が catch に届いている）', async () => {
    await seedFileNode(db, { name: 'dup', kind: 'folder' });

    const created = await addFileNode(
      createFolder(
        { parentId: ROOT_FILE_NODE_ID, name: 'dup', createdBy: await seedCreator(db) },
        { id: randomUUID() },
      ),
    );

    expect(created).toBeNull();
  });

  it('親が存在しないときは insert ごとロールバックして null を返す', async () => {
    const id = randomUUID();

    const created = await addFileNode(
      createFolder(
        {
          parentId: '11111111-1111-4111-8111-111111111111',
          name: 'orphan',
          createdBy: await seedCreator(db),
        },
        { id },
      ),
    );

    expect(created).toBeNull();
    expect(await rowById(id)).toBeUndefined();
  });

  it('親フォルダの版を同一トランザクションで増分する', async () => {
    const parent = await seedFileNode(db, { name: 'parent', kind: 'folder' });

    const created = await addFileNode(
      createFolder(
        { parentId: parent.id, name: 'child', createdBy: await seedCreator(db) },
        { id: randomUUID() },
      ),
    );

    expect(created?.version).toBe(1);
    expect((await rowById(parent.id))?.version).toBe(parent.version + 1);
  });
});

describe('saveFileNode', () => {
  it('移動先の親が存在しないときは null を返し、行を動かさない', async () => {
    const folder = await seedFileNode(db, { name: 'moved', kind: 'folder' });
    const parsed = rowToFileNode(folder);
    if (!parsed.ok) throw new Error('unreachable');

    const saved = await saveFileNode(
      { ...parsed.value, parentId: '11111111-1111-4111-8111-111111111111' },
      folder.version,
      { previousParentId: folder.parentId },
    );

    expect(saved).toBeNull();
    expect(await rowById(folder.id)).toEqual(folder);
  });

  it('読んだ後に移動されていたら、版が合っていても null を返す', async () => {
    const other = await seedFileNode(db, { name: 'other', kind: 'folder' });
    const folder = await seedFileNode(db, { name: 'moved', kind: 'folder', parentId: other.id });
    const parsed = rowToFileNode(folder);
    if (!parsed.ok) throw new Error('unreachable');

    const saved = await saveFileNode(
      { ...parsed.value, parentId: ROOT_FILE_NODE_ID },
      folder.version,
      { previousParentId: ROOT_FILE_NODE_ID },
    );

    expect(saved).toBeNull();
    expect(await rowById(folder.id)).toEqual(folder);
  });

  // 同時のトランザクションとの競合は、どの行を固定し、どの行を書くかで決まる。PGlite では競合そのものを
  // 起こせないので、発行する文で確かめる。
  describe('ほかのトランザクションと競合する行', () => {
    it('フォルダの移動は、移動先からルートの手前までの祖先を固定し、祖先には書かない', async () => {
      const { chain, deepest } = await seedFolderChain(3);
      const moved = await seedFileNode(db, { name: 'moved', kind: 'folder' });

      const { lockedIds, updatedIds } = await recordRowAccess(() => moveTo(moved, deepest.id));

      expect(lockedIds).toEqual(chain.map(({ id }) => id).toReversed());
      expect(updatedIds).toEqual([moved.id, deepest.id]);
    });

    it('フォルダの名前の変更とファイルの移動は、祖先を固定しない', async () => {
      const { deepest } = await seedFolderChain(2);
      const file = await seedFileNode(db, { name: 'a.txt', kind: 'file' });

      const renamed = await recordRowAccess(() => moveTo(deepest, deepest.parentId));
      const moved = await recordRowAccess(() => moveTo(file, deepest.id));

      expect(renamed).toEqual({ lockedIds: [], updatedIds: [deepest.id] });
      expect(moved).toEqual({ lockedIds: [], updatedIds: [file.id, deepest.id] });
    });
  });
});

describe('removeFileNodeSubtree', () => {
  it('子孫の数が上限を超えたら 1 行も消さずに too-large を返す', async () => {
    const folder = await seedSubtreeOfThree();
    limits.subtreeSize = 2;

    const result = await removeFileNodeSubtree(folder.id);

    expect(result).toEqual({ ok: false, error: { type: 'too-large', count: 3 } });
    expect(await rowById(folder.id)).toBeDefined();
    expect(await countRows()).toBe(3);
  });

  it('深さが上限を超えたら 1 行も消さずに too-deep を返す', async () => {
    const { root } = await seedFolderChain(4);
    limits.subtreeDepth = 2;

    const result = await removeFileNodeSubtree(root.id);

    expect(result).toEqual({ ok: false, error: { type: 'too-deep' } });
    // 打ち切られた分だけを消して成功を返すと、親を失った行が誰にも気づかれずに残る。
    expect(await countRows()).toBe(4);
  });

  it('上限ちょうどの深さなら削除する', async () => {
    const { root } = await seedFolderChain(3);
    limits.subtreeDepth = 2;

    const result = await removeFileNodeSubtree(root.id);

    expect(result.ok).toBe(true);
    expect(await countRows()).toBe(0);
  });

  it('上限ちょうどなら削除する（境界は「超えたら」拒否）', async () => {
    const folder = await seedSubtreeOfThree();
    limits.subtreeSize = 3;

    const result = await removeFileNodeSubtree(folder.id);

    expect(result.ok).toBe(true);
    expect(await countRows()).toBe(0);
  });
});

describe('findAncestorIds', () => {
  it('ルート行に到達する前に深さ上限へ達したら max-depth-exceeded を返す', async () => {
    const { deepest } = await seedFolderChain(3);
    limits.ancestorDepth = 2;

    expect(await findAncestorIds(deepest.id)).toEqual({
      ok: false,
      error: { type: 'max-depth-exceeded' },
    });
  });

  it('上限内でルート行に到達したら祖先を返す', async () => {
    const { deepest } = await seedFolderChain(3);
    limits.ancestorDepth = 8;

    const result = await findAncestorIds(deepest.id);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    expect(result.value).toContain(ROOT_FILE_NODE_ID);
  });
});

/** 自身 + 子 2 つ（計 3 行）のサブツリーを作り、その根を返す。 */
async function seedSubtreeOfThree() {
  const folder = await seedFileNode(db, { name: 'big', kind: 'folder' });
  await seedFileNode(db, { name: 'a.txt', kind: 'file', parentId: folder.id });
  await seedFileNode(db, { name: 'b.txt', kind: 'file', parentId: folder.id });
  return folder;
}

/** ルート直下から depth 段のフォルダ列を作り、両端（最上段と最下段）を返す。 */
async function seedFolderChain(depth: number) {
  const chain: Awaited<ReturnType<typeof seedFileNode>>[] = [];
  let parentId = ROOT_FILE_NODE_ID;
  for (let i = 0; i < depth; i++) {
    // 各段の parentId が直前の行に依存するため、この for は定義上逐次実行が正しい。
    // oxlint-disable-next-line no-await-in-loop
    const row = await seedFileNode(db, { name: `level-${i}`, kind: 'folder', parentId });
    chain.push(row);
    parentId = row.id;
  }
  const root = chain[0];
  const deepest = chain.at(-1);
  if (!root || !deepest) throw new Error('depth must be >= 1');
  return { chain, root, deepest };
}

async function moveTo(row: FileNodeRow, parentId: string) {
  const parsed = rowToFileNode(row);
  if (!parsed.ok) throw new Error('unreachable');
  const saved = await saveFileNode({ ...parsed.value, parentId }, row.version, {
    previousParentId: row.parentId,
  });
  expect(saved).not.toBeNull();
}

/** `run` のトランザクションが `FOR KEY SHARE` で読んだ行と、UPDATE した行の id を、実行順に返す。 */
async function recordRowAccess(run: () => Promise<void>) {
  const lockedIds: unknown[] = [];
  const updatedIds: unknown[] = [];
  const client = (db as unknown as { $client: PGlite }).$client;
  const transaction = client.transaction.bind(client);
  const spy = vi.spyOn(client, 'transaction').mockImplementation((callback) =>
    transaction((tx) => {
      const query = tx.query.bind(tx);
      tx.query = (text, params, options) => {
        const id = /"id" = \$(\d+)/.exec(text)?.[1];
        const ids = text.endsWith('for key share')
          ? lockedIds
          : text.startsWith('update')
            ? updatedIds
            : undefined;
        ids?.push(params?.[Number(id) - 1]);
        return query(text, params, options);
      };
      return callback(tx);
    }),
  );
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return { lockedIds, updatedIds };
}

function seedPendingFile(name: string, storageKey: string) {
  return seedFileNode(db, {
    name,
    kind: 'file',
    status: 'pending',
    storageKey,
    size: null,
    contentType: null,
  });
}

function rowById(id: string) {
  return db
    .select()
    .from(fileNodesTable)
    .where(eq(fileNodesTable.id, id))
    .then((rows) => rows[0]);
}

/** ルート行（マイグレーションが投入する固定行）を除いた行数。 */
function countRows() {
  return db
    .select()
    .from(fileNodesTable)
    .where(ne(fileNodesTable.id, ROOT_FILE_NODE_ID))
    .then((rows) => rows.length);
}
