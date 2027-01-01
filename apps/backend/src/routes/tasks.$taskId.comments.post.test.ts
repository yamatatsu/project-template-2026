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
import { seedTask } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

// 監査ログは出力そのものではなく「何を記録したか」を検証する（実出力の検証は packages/logger 側）。
vi.mock('@icasu/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@icasu/logger')>()),
  auditLog: vi.fn(),
}));

const client = testClient(
  withSession((await import('./tasks.$taskId.comments.post.ts')).default, testSession()),
);
const { db, dbPoolMax } = await import('@icasu/db/client');
const { taskCommentsTable, tasksTable, usersTable } = await import('@icasu/db/schema');
const { auditLog } = await import('@icasu/logger');

beforeAll(() => migrateTestDb(db));
beforeEach(async () => {
  vi.mocked(auditLog).mockClear();
  await seedSessionUser(db, 'member');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(taskCommentsTable);
  await db.delete(tasksTable);
  await db.delete(usersTable);
});

function postComment(taskId: string, body: string) {
  return client.tasks[':id'].comments.$post({ param: { id: taskId }, json: { body } });
}

describe('POST /tasks/:id/comments', () => {
  it.each(['member', 'admin'] as const)('lets a %s add a comment', async (role) => {
    await db.delete(usersTable);
    await seedSessionUser(db, role);
    const task = await seedTask(db, { title: 'commented' });

    const res = await postComment(task.id, 'hello');

    expect(res.status).toBe(201);
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.userSub, testSession().userSub));
    const [saved] = await db.select().from(taskCommentsTable);
    expect(saved).toMatchObject({ taskId: task.id, body: 'hello', createdBy: user?.id });
    expect(await res.json()).toEqual({
      id: saved?.id,
      taskId: task.id,
      body: 'hello',
      createdBy: user?.id,
      createdByUserSub: testSession().userSub,
      meta: {
        version: 1,
        createdAt: saved?.createdAt.toISOString(),
        updatedAt: saved?.updatedAt.toISOString(),
      },
    });
  });

  it('keeps line breaks and surrounding whitespace as entered', async () => {
    const task = await seedTask(db, { title: 'commented' });

    await postComment(task.id, '  first\n\nsecond\n');

    const [saved] = await db.select().from(taskCommentsTable);
    expect(saved?.body).toBe('  first\n\nsecond\n');
  });

  // 進めると、編集中の人がコメントを付けられただけで 409 になる。
  it('does not bump the version of the task', async () => {
    const task = await seedTask(db, { title: 'commented' });

    await postComment(task.id, 'hello');

    const [after] = await db.select().from(tasksTable);
    expect(after).toEqual(task);
  });

  it.each([
    { name: 'empty', body: '' },
    { name: 'whitespace only (including full-width)', body: ' \n\t　' },
    { name: 'longer than 2,000 characters', body: 'a'.repeat(2001) },
  ])('returns 400 for a body that is $name', async ({ body }) => {
    const task = await seedTask(db, { title: 'commented' });

    const res = await postComment(task.id, body);

    expect(res.status).toBe(400);
    expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
  });

  it('accepts a body of exactly 2,000 characters', async () => {
    const task = await seedTask(db, { title: 'commented' });
    expect((await postComment(task.id, 'a'.repeat(2000))).status).toBe(201);
  });

  it('returns 404 for a non-existent task and leaves no comment', async () => {
    const res = await postComment('00000000-0000-0000-0000-000000000000', 'hello');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Task not found' });
    expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('records a comment.created audit event without the body', async () => {
    const task = await seedTask(db, { title: 'commented' });

    await postComment(task.id, 'secret body');

    const [saved] = await db.select().from(taskCommentsTable);
    // 項目が増えて本文が混ざっても気付けるように、全体を比べる。
    expect(vi.mocked(auditLog).mock.calls).toEqual([
      [
        {
          action: 'comment.created',
          outcome: 'success',
          actor: { userSub: testSession().userSub, role: 'member' },
          target: { type: 'comment', id: saved?.id },
          detail: { taskId: task.id },
        },
      ],
    ]);
  });

  describe('when DSQL aborts the transaction (SQLSTATE 40001)', () => {
    it.each(['OC000', 'OC001'] as const)(
      'retries on %s, then adds one comment and records one audit event',
      async (code) => {
        const task = await seedTask(db, { title: 'commented' });
        const transaction = vi.spyOn(db, 'transaction');

        const res = await withDsqlOccError(db, { table: taskCommentsTable, code, times: 2 }, () =>
          postComment(task.id, 'hello'),
        );

        expect(res.status).toBe(201);
        expect(transaction).toHaveBeenCalledTimes(3);
        expect(await db.select().from(taskCommentsTable)).toHaveLength(1);
        expect(auditLog).toHaveBeenCalledTimes(1);
      },
    );

    it('returns 404 when the transaction it conflicted with deleted the task', async () => {
      const task = await seedTask(db, { title: 'commented' });
      vi.spyOn(db, 'transaction').mockImplementationOnce(async () => {
        await db.delete(tasksTable);
        throw Object.assign(new Error('conflict'), { code: '40001' });
      });

      const res = await postComment(task.id, 'hello');

      expect(res.status).toBe(404);
      expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
    });

    it('returns 409 and adds nothing when every attempt fails', async () => {
      const task = await seedTask(db, { title: 'commented' });
      const transaction = vi.spyOn(db, 'transaction');

      const res = await withDsqlOccError(db, { table: taskCommentsTable, code: 'OC000' }, () =>
        postComment(task.id, 'hello'),
      );

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'Version conflict', entity: 'task', id: task.id });
      expect(transaction).toHaveBeenCalledTimes(3);
      expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('returns 500, not 409, when every attempt fails for a schema change (OC001)', async () => {
      const task = await seedTask(db, { title: 'target' });
      const transaction = vi.spyOn(db, 'transaction');

      const res = await withDsqlOccError(db, { table: taskCommentsTable, code: 'OC001' }, () =>
        postComment(task.id, 'hello'),
      );

      expect(res.status).toBe(500);
      expect(transaction).toHaveBeenCalledTimes(dbPoolMax + 1);
      expect(auditLog).not.toHaveBeenCalled();
    });
  });
});
