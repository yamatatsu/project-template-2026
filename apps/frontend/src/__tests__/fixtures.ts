import type { InferResponseType } from 'hono/client';

import { type Task } from '@/entities/task';
import { type User } from '@/entities/user';
import type { client } from '@/shared/api';

// 画面（pages/tasks）に閉じた型なので、公開面を広げずに RPC から直接取り出す。
type TaskComment = InferResponseType<
  (typeof client.tasks)[':id']['comments']['$get'],
  200
>['items'][number];

/** 妥当な既定値入りの Task フィクスチャを作る。必要なフィールドだけ上書きする。 */
export function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    title: 'サンプルタスク',
    description: '説明テキスト',
    status: 'todo',
    priority: 'medium',
    dueDate: '2026-07-01T00:00:00.000Z',
    createdBy: 'test-user',
    meta: {
      version: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-02T00:00:00.000Z',
    },
    ...overrides,
  };
}

/** GET /tasks のレスポンス形（items + total）のフィクスチャを作る。 */
export function makeTaskList(items: Task[], total: number = items.length) {
  return { items, total };
}

/** 妥当な既定値入りの TaskComment フィクスチャを作る。必要なフィールドだけ上書きする。 */
export function makeTaskComment(overrides: Partial<TaskComment> = {}): TaskComment {
  return {
    id: '33333333-3333-3333-3333-333333333333',
    taskId: '11111111-1111-1111-1111-111111111111',
    body: 'サンプルコメント',
    createdBy: '22222222-2222-2222-2222-222222222222',
    createdByUserSub: 'sample-user',
    meta: {
      version: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

/** 妥当な既定値入りの User フィクスチャを作る。必要なフィールドだけ上書きする。 */
export function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: '22222222-2222-2222-2222-222222222222',
    userSub: 'sample-user',
    role: 'member',
    meta: {
      version: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-02T00:00:00.000Z',
    },
    ...overrides,
  };
}

/** GET /users のレスポンス形（items + total）のフィクスチャを作る。 */
export function makeUserList(items: User[], total: number = items.length) {
  return { items, total };
}

/** Hono RPC の Response 相当の偽オブジェクト（`client.*` の戻り値の形）を作る。 */
export function rpcResponse<T>(body: T, init: { ok?: boolean; status?: number } = {}) {
  const ok = init.ok ?? true;
  return {
    ok,
    status: init.status ?? (ok ? 200 : 500),
    json: async () => body,
  };
}
