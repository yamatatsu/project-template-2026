import { testClient } from 'hono/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb, testSession, withSession } from '../__tests__/support.ts';
import { seedTask, seedTaskComment, seedUser } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

const client = testClient(
  withSession((await import('./tasks.$taskId.comments.list.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { taskCommentsTable, tasksTable, usersTable } = await import('@icasu/db/schema');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  await db.delete(taskCommentsTable);
  await db.delete(tasksTable);
  await db.delete(usersTable);
});

describe('GET /tasks/:id/comments', () => {
  it('returns only the comments of the task, oldest first, with the user_sub of the author', async () => {
    const author = await seedUser(db, { userSub: 'author', role: 'admin' });
    const task = await seedTask(db, { title: 'commented' });
    const other = await seedTask(db, { title: 'other' });
    const newer = await seedTaskComment(db, {
      taskId: task.id,
      body: 'newer',
      createdBy: author.id,
      createdAt: new Date('2026-07-02T00:00:00Z'),
    });
    const older = await seedTaskComment(db, {
      taskId: task.id,
      body: 'older',
      createdBy: author.id,
      createdAt: new Date('2026-07-01T00:00:00Z'),
    });
    await seedTaskComment(db, { taskId: other.id, createdBy: author.id });

    const res = await client.tasks[':id'].comments.$get({ param: { id: task.id } });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { items: Record<string, unknown>[] };
    expect(json.items.map(({ id }) => id)).toEqual([older.id, newer.id]);
    expect(json.items[0]).toEqual({
      id: older.id,
      taskId: task.id,
      body: 'older',
      createdBy: author.id,
      createdByUserSub: 'author',
      meta: {
        version: 1,
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: older.updatedAt.toISOString(),
      },
    });
  });

  // 一覧系の既定のページの上限（100 件）で切れないことを確かめる。
  it('returns every comment without paging', async () => {
    const author = await seedUser(db, { userSub: 'author', role: 'member' });
    const task = await seedTask(db, { title: 'busy' });
    await Promise.all(
      Array.from({ length: 101 }, () =>
        seedTaskComment(db, { taskId: task.id, createdBy: author.id }),
      ),
    );

    const res = await client.tasks[':id'].comments.$get({ param: { id: task.id } });

    const json = (await res.json()) as { items: unknown[] };
    expect(json.items).toHaveLength(101);
  });

  it('returns an empty list for a task without comments', async () => {
    const task = await seedTask(db, { title: 'quiet' });

    const res = await client.tasks[':id'].comments.$get({ param: { id: task.id } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it('returns 404 for a non-existent task', async () => {
    const res = await client.tasks[':id'].comments.$get({
      param: { id: '00000000-0000-0000-0000-000000000000' },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Task not found' });
  });
});
