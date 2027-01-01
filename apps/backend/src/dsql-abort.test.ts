import type { AuthConfig, AuthEnv } from '@icasu/backend-auth';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { testClient } from 'hono/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import {
  migrateTestDb,
  seedSessionUser,
  testSession,
  withDsqlAborts,
} from './__tests__/support.ts';
import {
  clearFileNodes,
  seedFileNode,
  seedTask,
  seedTaskComment,
  seedUser,
} from './routes/__tests__/seed.ts';

// DSQL のスキーマや設定の変更による中断は、読み取りも含むどのクエリでも起きる。再試行に通し忘れたクエリが
// あればここで落ちるように、ルートごとのテストではなく、全エンドポイントを 1 か所で確かめる。

vi.mock('@icasu/db/client', () =>
  import('./__tests__/support.ts').then((m) => m.createTestDbModule()),
);

vi.mock('@icasu/backend-auth', () => ({
  createAuth: () => ({
    navRoute: new Hono(),
    requireSession: createMiddleware<AuthEnv>(async (c, next) => {
      c.set('session', testSession());
      await next();
    }),
  }),
}));

vi.mock('@icasu/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@icasu/logger')>()),
  auditLog: vi.fn(),
}));

vi.mock('@icasu/object-storage', () => {
  const presigned = { url: 'https://example.test/object', headers: {}, expiresIn: 60 };
  return {
    createUploadUrl: vi.fn(async () => ({ ok: true, value: presigned })),
    createDownloadUrl: vi.fn(async () => ({ ok: true, value: presigned })),
    headObject: vi.fn(async () => ({ ok: true, value: { size: 1, contentType: 'text/plain' } })),
    deleteObjects: vi.fn(async () => ({ ok: true, value: undefined })),
  };
});

const { createApp } = await import('./app.ts');
// 認証は差し替えてあるので、設定は読まれない。
const app = createApp({ auth: {} as AuthConfig });
const client = testClient(app);
const { db, dbPoolMax } = await import('@icasu/db/client');
const { ROOT_FILE_NODE_ID, taskCommentsTable, tasksTable, usersTable } =
  await import('@icasu/db/schema');
const { auditLog, logger } = await import('@icasu/logger');
const storage = await import('@icasu/object-storage');

beforeAll(() => migrateTestDb(db));
afterEach(async () => {
  vi.clearAllMocks();
  await clearFileNodes(db);
  await db.delete(taskCommentsTable);
  await db.delete(tasksTable);
  await db.delete(usersTable);
});

const taskContent = {
  title: 'task',
  description: null,
  status: 'todo',
  priority: 'medium',
  dueDate: null,
} as const;

interface EndpointCase {
  endpoint: string;
  /** 前提の行を用意し、中断を起こしながら実行するリクエストを返す。 */
  prepare: () => Promise<() => Promise<{ status: number }>>;
  status?: number;
  audits?: string[];
  /** 1 回だけ呼ばれるはずの S3 の操作。 */
  storageCall?: keyof typeof storage;
}

const cases: EndpointCase[] = [
  { endpoint: 'GET /me', prepare: async () => () => client.me.$get() },
  {
    endpoint: 'GET /tasks',
    prepare: async () => () => client.tasks.$get({ query: {} }),
  },
  {
    endpoint: 'GET /tasks/:id',
    prepare: async () => {
      const { id } = await seedTask(db, { title: 'task' });
      return () => client.tasks[':id'].$get({ param: { id } });
    },
  },
  {
    endpoint: 'POST /tasks',
    prepare: async () => () => client.tasks.$post({ json: taskContent }),
    status: 201,
    audits: ['task.created'],
  },
  {
    endpoint: 'PUT /tasks/:id',
    prepare: async () => {
      const { id, version } = await seedTask(db, { title: 'task' });
      const json = { ...taskContent, expectedVersion: version };
      return () => client.tasks[':id'].$put({ param: { id }, json });
    },
    audits: ['task.updated'],
  },
  {
    endpoint: 'DELETE /tasks/:id',
    prepare: async () => {
      const { id } = await seedTask(db, { title: 'task' });
      return () => client.tasks[':id'].$delete({ param: { id } });
    },
    audits: ['task.deleted'],
  },
  {
    endpoint: 'GET /tasks/:id/comments',
    prepare: async () => {
      const { id } = await seedTask(db, { title: 'task' });
      await seedTaskComment(db, { taskId: id });
      return () => client.tasks[':id'].comments.$get({ param: { id } });
    },
  },
  {
    endpoint: 'POST /tasks/:id/comments',
    prepare: async () => {
      const { id } = await seedTask(db, { title: 'task' });
      return () => client.tasks[':id'].comments.$post({ param: { id }, json: { body: 'hello' } });
    },
    status: 201,
    audits: ['comment.created'],
  },
  {
    endpoint: 'GET /files',
    prepare: async () => () => client.files.$get({ query: { parentId: ROOT_FILE_NODE_ID } }),
  },
  {
    endpoint: 'GET /files/search',
    prepare: async () => {
      // ヒットが無いと、行を取り直す 2 本目のクエリが走らない。
      await seedFileNode(db, { name: 'hit' });
      return () => client.files.search.$get({ query: { q: 'hit' } });
    },
  },
  {
    endpoint: 'POST /files',
    prepare: async () => () =>
      client.files.$post({ json: { parentId: ROOT_FILE_NODE_ID, name: 'docs', kind: 'folder' } }),
    status: 201,
    audits: ['file.created'],
  },
  {
    endpoint: 'POST /files',
    prepare: async () => {
      // 再利用する pending 行があると、フォルダの作成とは別の書き込み（reuseUploadTarget）を通る。
      const pending = { kind: 'file', status: 'pending', size: null, contentType: null } as const;
      await seedFileNode(db, { name: 'a.txt', ...pending });
      const file = { kind: 'file', name: 'a.txt', size: 1, contentType: 'text/plain' } as const;
      return () => client.files.$post({ json: { parentId: ROOT_FILE_NODE_ID, ...file } });
    },
    status: 201,
    audits: ['file.created'],
    storageCall: 'createUploadUrl',
  },
  {
    endpoint: 'POST /files/:id/uploaded',
    prepare: async () => {
      const pending = { kind: 'file', status: 'pending', size: null, contentType: null } as const;
      const { id, version } = await seedFileNode(db, { name: 'a.txt', ...pending });
      const json = { expectedVersion: version };
      return () => client.files[':id'].uploaded.$post({ param: { id }, json });
    },
    audits: ['file.uploaded'],
    storageCall: 'headObject',
  },
  {
    endpoint: 'POST /files/:id/uploaded',
    prepare: async () => {
      // 実体が S3 に無いと、確定とは別の書き込み（removeFileNodeIfVersionMatches）を通る。
      vi.mocked(storage.headObject).mockResolvedValueOnce({ ok: true, value: null });
      const pending = { kind: 'file', status: 'pending', size: null, contentType: null } as const;
      const { id, version } = await seedFileNode(db, { name: 'a.txt', ...pending });
      const json = { expectedVersion: version };
      return () => client.files[':id'].uploaded.$post({ param: { id }, json });
    },
    status: 409,
    storageCall: 'headObject',
  },
  {
    endpoint: 'PUT /files/:id',
    prepare: async () => {
      const { id, version } = await seedFileNode(db, { name: 'docs' });
      const json = { parentId: ROOT_FILE_NODE_ID, name: 'renamed', expectedVersion: version };
      return () => client.files[':id'].$put({ param: { id }, json });
    },
    audits: ['file.renamed'],
  },
  {
    endpoint: 'DELETE /files/:id',
    prepare: async () => {
      const { id } = await seedFileNode(db, { name: 'a.txt', kind: 'file' });
      return () => client.files[':id'].$delete({ param: { id } });
    },
    audits: ['file.deleted'],
    storageCall: 'deleteObjects',
  },
  {
    endpoint: 'GET /files/:id/content',
    prepare: async () => {
      const { id } = await seedFileNode(db, { name: 'a.txt', kind: 'file' });
      const query = { disposition: 'attachment' } as const;
      return () => client.files[':id'].content.$get({ param: { id }, query });
    },
    audits: ['file.url_issued'],
    storageCall: 'createDownloadUrl',
  },
  {
    endpoint: 'GET /users',
    prepare: async () => () => client.users.$get({ query: {} }),
  },
  {
    endpoint: 'GET /users/:id',
    prepare: async () => {
      const { id } = await seedUser(db, { userSub: 'target', role: 'member' });
      return () => client.users[':id'].$get({ param: { id } });
    },
  },
  {
    endpoint: 'PUT /users/:id',
    prepare: async () => {
      const { id, version } = await seedUser(db, { userSub: 'target', role: 'member' });
      const json = { role: 'admin', expectedVersion: version } as const;
      return () => client.users[':id'].$put({ param: { id }, json });
    },
    audits: ['user.role_changed'],
  },
];

describe('when DSQL aborts every query and transaction once (OC001)', () => {
  beforeEach(() => seedSessionUser(db, 'admin'));

  it.each(cases)(
    '$endpoint succeeds without repeating side effects',
    async ({ prepare, status = 200, audits = [], storageCall }) => {
      const request = await prepare();

      const { result: res, abortCount } = await withDsqlAborts(db, { code: 'OC001' }, request);

      expect(res.status).toBe(status);
      expect(abortCount).toBeGreaterThan(0);
      expect(vi.mocked(auditLog).mock.calls.map(([{ action }]) => action)).toEqual(audits);
      expect(calledStorageOperations()).toEqual(storageCall ? [storageCall] : []);
    },
  );

  it('covers every endpoint', () => {
    const endpoints = app.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => `${method} ${path}`);

    expect(new Set(cases.map(({ endpoint }) => endpoint))).toEqual(new Set(endpoints));
  });
});

/** 呼ばれた S3 の操作を、呼ばれた回数だけ並べる。 */
function calledStorageOperations() {
  return Object.entries(storage).flatMap(([name, operation]) =>
    vi.mocked(operation as () => unknown).mock.calls.map(() => name),
  );
}

it('provisions a first-time user once when DSQL aborts every query once', async () => {
  const { result: res } = await withDsqlAborts(db, { code: 'OC001' }, () => client.me.$get());

  expect(res.status).toBe(200);
  expect(await db.select().from(usersTable)).toHaveLength(1);
  expect(auditLog).toHaveBeenCalledTimes(1);
});

// 本番では、スキーマの変更の後、プールのすべての接続が 1 回ずつ中断される。やり直しが毎回別の古い接続に当たる、
// 最悪の場合を再現する（PGlite の接続は 1 本なので、同じ処理を接続の数だけ続けて中断させる）。
describe('when every connection in the pool is stale', () => {
  it('succeeds in a query outside a transaction', async () => {
    await seedSessionUser(db, 'admin');

    const { result: res, abortCount } = await withDsqlAborts(
      db,
      { code: 'OC001', times: dbPoolMax },
      () => client.me.$get(),
    );

    expect(res.status).toBe(200);
    expect(abortCount).toBe(dbPoolMax);
  });

  it('succeeds in a transaction', async () => {
    await seedSessionUser(db, 'admin');
    const folder = await seedFileNode(db, { name: 'docs' });

    const { result: res } = await withDsqlAborts(db, { code: 'OC001', times: dbPoolMax }, () =>
      client.files[':id'].$delete({ param: { id: folder.id } }),
    );

    expect(res.status).toBe(200);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });
});

it('returns 500 and logs the OC code when a read keeps being aborted', async () => {
  const warn = vi.spyOn(logger, 'warn');

  const { result: res, abortCount } = await withDsqlAborts(
    db,
    { code: 'OC001', times: Infinity },
    () => client.me.$get(),
  );

  expect(res.status).toBe(500);
  expect(abortCount).toBe(dbPoolMax + 1);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ ocCode: 'OC001' }),
    expect.any(String),
  );
});
