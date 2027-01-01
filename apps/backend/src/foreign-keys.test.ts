import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb } from './__tests__/support.ts';
import {
  clearFileNodes,
  seedFileNode,
  seedTask,
  seedTaskComment,
  seedUser,
} from './routes/__tests__/seed.ts';

// 参照の制約は特定のルートに属さず、アプリが先に存在を確かめるのでルートからは届かないものもある。DB が拒むことを
// 直接確かめる。

vi.mock('@icasu/db/client', () =>
  import('./__tests__/support.ts').then((m) => m.createTestDbModule()),
);

const { db } = await import('@icasu/db/client');
const { fileNodesTable, ROOT_FILE_NODE_ID, taskCommentsTable, tasksTable, usersTable } =
  await import('@icasu/db/schema');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await clearFileNodes(db);
  await db.delete(taskCommentsTable);
  await db.delete(tasksTable);
  await db.delete(usersTable);
});

const FOREIGN_KEY_VIOLATION = { cause: { code: '23503' } };
const CHECK_VIOLATION = { cause: { code: '23514' } };

describe('adding a row that points to a missing parent', () => {
  it.each([
    {
      reference: 'tasks.created_by',
      add: () => seedTask(db, { title: 'a', createdBy: randomUUID() }),
    },
    {
      reference: 'task_comments.task_id',
      add: () => seedTaskComment(db, { taskId: randomUUID() }),
    },
    {
      reference: 'task_comments.created_by',
      add: async () => {
        const task = await seedTask(db, { title: 'a' });
        return seedTaskComment(db, { taskId: task.id, createdBy: randomUUID() });
      },
    },
    {
      reference: 'file_nodes.created_by',
      add: () => seedFileNode(db, { name: 'a', createdBy: randomUUID() }),
    },
    {
      reference: 'file_nodes.parent_id',
      add: () => seedFileNode(db, { name: 'a', parentId: randomUUID() }),
    },
  ])('is rejected for $reference', async ({ add }) => {
    await expect(add()).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
  });
});

describe('deleting a row that others point to', () => {
  it.each([
    { child: 'a task', seedChild: () => seedTask(db, { title: 'a' }) },
    { child: 'a file node', seedChild: () => seedFileNode(db, { name: 'a' }) },
    {
      child: 'a comment',
      seedChild: async () => {
        const author = await seedUser(db, { userSub: 'author', role: 'member' });
        // タスクの作成者と分けて、コメントだけが指す利用者を消す。
        const task = await seedTask(db, { title: 'a' });
        await seedTaskComment(db, { taskId: task.id, createdBy: author.id });
        return { createdBy: author.id };
      },
    },
  ])('is rejected for a user who created $child', async ({ seedChild }) => {
    const { createdBy } = await seedChild();
    if (createdBy === null) throw new Error('unreachable');

    await expect(db.delete(usersTable).where(eq(usersTable.id, createdBy))).rejects.toMatchObject(
      FOREIGN_KEY_VIOLATION,
    );
  });

  it('is rejected for a folder with children', async () => {
    const folder = await seedFileNode(db, { name: 'parent' });
    await seedFileNode(db, { name: 'child', parentId: folder.id });

    await expect(
      db.delete(fileNodesTable).where(eq(fileNodesTable.id, folder.id)),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
  });
});

describe('the creator of a file node', () => {
  it('cannot be omitted except for the root row', async () => {
    const now = new Date();

    await expect(
      db.insert(fileNodesTable).values({
        parentId: ROOT_FILE_NODE_ID,
        name: 'a',
        kind: 'folder',
        status: 'ready',
        version: 1,
        createdAt: now,
        updatedAt: now,
      }),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });
});
