import { eq } from 'drizzle-orm';
import { testClient } from 'hono/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { migrateTestDb, testSession, withDsqlOccError, withSession } from '../__tests__/support.ts';
import { seedUser } from './__tests__/seed.ts';

vi.mock('@icasu/db/client', () =>
  import('../__tests__/support.ts').then((m) => m.createTestDbModule()),
);

// 監査ログは出力そのものではなく「何を記録したか」を検証する（実出力の検証は packages/logger 側）。
vi.mock('@icasu/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@icasu/logger')>()),
  auditLog: vi.fn(),
}));

const client = testClient(
  withSession((await import('./users.$userId.put.ts')).default, testSession()),
);
const { db } = await import('@icasu/db/client');
const { usersTable } = await import('@icasu/db/schema');
const { auditLog } = await import('@icasu/logger');

beforeAll(() => migrateTestDb(db));
beforeEach(() => vi.mocked(auditLog).mockClear());
afterEach(() => db.delete(usersTable));

// session の userSub（testSession の既定 'test-user'）に解決される行。
const seedViewer = (role: 'member' | 'admin') => seedUser(db, { userSub: 'test-user', role });
const seedTarget = (role: 'member' | 'admin', version = 1) =>
  seedUser(db, { userSub: 'target-user', role, version });

const findRow = async (id: string) => {
  const [row] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  return row;
};

describe('PUT /users/:id', () => {
  it.each([
    { from: 'member', to: 'admin' },
    { from: 'admin', to: 'member' },
  ] as const)('changes another user from $from to $to and bumps the version', async (roles) => {
    await seedViewer('admin');
    const target = await seedTarget(roles.from);

    const res = await client.users[':id'].$put({
      param: { id: target.id },
      json: { role: roles.to, expectedVersion: target.version },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: target.id,
      userSub: 'target-user',
      role: roles.to,
      meta: {
        version: target.version + 1,
        createdAt: target.createdAt.toISOString(),
        updatedAt: expect.any(String),
      },
    });
    expect(await findRow(target.id)).toMatchObject({ role: roles.to, version: target.version + 1 });
  });

  it('returns 409 when DSQL aborts the update as a data conflict (OC000)', async () => {
    await seedViewer('admin');
    const target = await seedTarget('member');

    const res = await withDsqlOccError(db, { table: usersTable, code: 'OC000' }, () =>
      client.users[':id'].$put({
        param: { id: target.id },
        json: { role: 'admin', expectedVersion: target.version },
      }),
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Version conflict', entity: 'user', id: target.id });
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('records a user.role_changed audit event with the transition', async () => {
    await seedViewer('admin');
    const target = await seedTarget('member');

    await client.users[':id'].$put({
      param: { id: target.id },
      json: { role: 'admin', expectedVersion: target.version },
    });

    expect(auditLog).toHaveBeenCalledExactlyOnceWith({
      action: 'user.role_changed',
      outcome: 'success',
      actor: { userSub: 'test-user', role: 'admin' },
      target: { type: 'user', id: target.id },
      detail: { fromVersion: 1, toVersion: 2, fromRole: 'member', toRole: 'admin' },
    });
  });

  it('does not record an audit event when the role stays the same', async () => {
    await seedViewer('admin');
    const target = await seedTarget('member');

    const res = await client.users[':id'].$put({
      param: { id: target.id },
      json: { role: 'member', expectedVersion: target.version },
    });

    expect(res.status).toBe(200);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('returns 409 on a stale expectedVersion and leaves the row untouched', async () => {
    await seedViewer('admin');
    const target = await seedTarget('member', 2);

    const res = await client.users[':id'].$put({
      param: { id: target.id },
      json: { role: 'admin', expectedVersion: 1 },
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Version conflict', entity: 'user', id: target.id });
    expect(await findRow(target.id)).toMatchObject({ role: 'member', version: 2 });
    expect(auditLog).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'missing expectedVersion', json: { role: 'admin' } },
    { name: 'unknown role', json: { role: 'superadmin', expectedVersion: 1 } },
  ])('rejects an invalid body ($name) with 400', async ({ json }) => {
    await seedViewer('admin');
    const target = await seedTarget('member');

    const res = await client.users[':id'].$put({
      param: { id: target.id },
      // 型契約に反する入力への zValidator の 400 を確かめるため、json だけ型を外す。
      json: json as never,
    });

    expect(res.status).toBe(400);
    expect(await findRow(target.id)).toMatchObject({ role: 'member', version: 1 });
  });

  it('returns 404 when updating a non-existent uuid', async () => {
    await seedViewer('admin');

    const res = await client.users[':id'].$put({
      param: { id: '00000000-0000-0000-0000-000000000000' },
      json: { role: 'admin', expectedVersion: 1 },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'User not found' });
  });

  it('returns 400 for a param that is not a uuid', async () => {
    await seedViewer('admin');

    const res = await client.users[':id'].$put({
      param: { id: 'not-a-uuid' },
      json: { role: 'admin', expectedVersion: 1 },
    });

    expect(res.status).toBe(400);
  });

  it('returns 403 with a reason when an admin tries to demote themselves', async () => {
    const viewer = await seedViewer('admin');

    const res = await client.users[':id'].$put({
      param: { id: viewer.id },
      json: { role: 'member', expectedVersion: viewer.version },
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', reason: 'self-demotion-forbidden' });
    expect(await findRow(viewer.id)).toMatchObject({ role: 'admin', version: viewer.version });
  });

  it('returns 403 when a member tries to promote themselves (user:write is admin-only)', async () => {
    const viewer = await seedViewer('member');

    const res = await client.users[':id'].$put({
      param: { id: viewer.id },
      json: { role: 'admin', expectedVersion: viewer.version },
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(await findRow(viewer.id)).toMatchObject({ role: 'member' });
  });
});
