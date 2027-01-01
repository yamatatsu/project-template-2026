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
import { seedTask, seedTaskComment } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

// 監査ログは出力そのものではなく「何を記録したか」を検証する（実出力の検証は packages/logger 側）。
vi.mock('@icasu/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@icasu/logger')>()),
  auditLog: vi.fn(),
}));

const client = testClient(
  withSession((await import('./tasks.$taskId.delete.ts')).default, testSession()),
);
const { db, dbPoolMax } = await import('@icasu/db/client');
const { taskCommentsTable, tasksTable, usersTable } = await import('@icasu/db/schema');
const { auditLog } = await import('@icasu/logger');

beforeAll(() => migrateTestDb(db));
// DELETE は task:write（admin 限定）なので、session ユーザーを admin として用意する。
beforeEach(async () => {
  vi.mocked(auditLog).mockClear();
  await seedSessionUser(db, 'admin');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(taskCommentsTable);
  await db.delete(tasksTable);
  await db.delete(usersTable);
});

describe('DELETE /tasks/:id', () => {
  it('deletes an existing task and removes it from the table', async () => {
    const created = await seedTask(db, { title: 'delete me' });

    const res = await client.tasks[':id'].$delete({ param: { id: created.id } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    // 取得系ルートに依存せず、DB を直接見て消えていることを確認する。
    const remaining = await db.select().from(tasksTable).where(eq(tasksTable.id, created.id));
    expect(remaining).toHaveLength(0);
  });

  it('returns 404 when deleting a non-existent uuid', async () => {
    const res = await client.tasks[':id'].$delete({
      param: { id: '00000000-0000-0000-0000-000000000000' },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Task not found' });
  });

  it('records a task.deleted audit event with the acting user', async () => {
    const created = await seedTask(db, { title: 'delete me' });

    await client.tasks[':id'].$delete({ param: { id: created.id } });

    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'task.deleted',
        outcome: 'success',
        actor: expect.objectContaining({ userSub: testSession().userSub, role: 'admin' }),
        target: { type: 'task', id: created.id },
      }),
    );
  });

  // 存在しない id への試行は不正の兆候ではないので証跡に残さない（404 はアクセスログで追える）。
  it('does not record an audit event when the task does not exist', async () => {
    await client.tasks[':id'].$delete({
      param: { id: '00000000-0000-0000-0000-000000000000' },
    });

    expect(auditLog).not.toHaveBeenCalled();
  });

  it('deletes the comments of the task and keeps those of other tasks', async () => {
    const target = await seedTask(db, { title: 'delete me' });
    const other = await seedTask(db, { title: 'keep me' });
    await seedTaskComment(db, { taskId: target.id });
    await seedTaskComment(db, { taskId: target.id });
    const kept = await seedTaskComment(db, { taskId: other.id });

    const res = await client.tasks[':id'].$delete({ param: { id: target.id } });

    expect(res.status).toBe(200);
    const remaining = await db.select().from(taskCommentsTable);
    expect(remaining.map(({ id }) => id)).toEqual([kept.id]);
  });

  describe('when DSQL aborts the transaction (SQLSTATE 40001)', () => {
    it.each(['OC000', 'OC001'] as const)(
      'retries on %s, then deletes the task and records one audit event',
      async (code) => {
        const created = await seedTask(db, { title: 'delete me' });
        await seedTaskComment(db, { taskId: created.id });
        const deletion = vi.spyOn(db, 'delete');

        const res = await withDsqlOccError(db, { table: tasksTable, code, times: 2 }, () =>
          client.tasks[':id'].$delete({ param: { id: created.id } }),
        );

        expect(res.status).toBe(200);
        expect(deletion).toHaveBeenCalledTimes(3);
        expect(await db.select().from(tasksTable)).toHaveLength(0);
        expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
        expect(auditLog).toHaveBeenCalledTimes(1);
      },
    );

    it('deletes a comment that was added by the transaction it conflicted with', async () => {
      const created = await seedTask(db, { title: 'delete me' });
      const returning = async () => {
        await seedTaskComment(db, { taskId: created.id });
        throw Object.assign(new Error('(OC000)'), { code: '40001' });
      };
      vi.spyOn(db, 'delete').mockReturnValueOnce({ where: () => ({ returning }) } as never);

      const res = await client.tasks[':id'].$delete({ param: { id: created.id } });

      expect(res.status).toBe(200);
      expect(await db.select().from(taskCommentsTable)).toHaveLength(0);
    });

    it('returns 409 and deletes nothing when every attempt fails', async () => {
      const created = await seedTask(db, { title: 'delete me' });
      await seedTaskComment(db, { taskId: created.id });
      const deletion = vi.spyOn(db, 'delete');

      const res = await withDsqlOccError(db, { table: tasksTable, code: 'OC000' }, () =>
        client.tasks[':id'].$delete({ param: { id: created.id } }),
      );

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: 'Version conflict',
        entity: 'task',
        id: created.id,
      });
      expect(deletion).toHaveBeenCalledTimes(3);
      expect(await db.select().from(tasksTable)).toHaveLength(1);
      expect(await db.select().from(taskCommentsTable)).toHaveLength(1);
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('returns 500, not 409, when every attempt fails for a schema change (OC001)', async () => {
      const task = await seedTask(db, { title: 'target' });
      const deletion = vi.spyOn(db, 'delete');

      const res = await withDsqlOccError(db, { table: tasksTable, code: 'OC001' }, () =>
        client.tasks[':id'].$delete({ param: { id: task.id } }),
      );

      expect(res.status).toBe(500);
      expect(deletion).toHaveBeenCalledTimes(dbPoolMax + 1);
      expect(auditLog).not.toHaveBeenCalled();
    });
  });
});
