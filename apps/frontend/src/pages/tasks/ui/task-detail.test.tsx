import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, makeTaskList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const detailGet = vi.fn();

// 権限による見え方の差を検証するため、permissions をテストごとに差し替える。
const { session } = vi.hoisted(() => ({ session: { permissions: [] as string[] } }));

vi.mock('@/shared/api', () => ({
  client: {
    me: {
      $get: () =>
        Promise.resolve(
          rpcResponse({
            userSub: 'test-user',
            email: 'test@example.com',
            permissions: session.permissions,
          }),
        ),
    },
    tasks: Object.assign(
      // 並んで出る一覧の中身は本テストの関心外なので空配列で十分。
      { $get: () => Promise.resolve(rpcResponse(makeTaskList([]))), $post: vi.fn() },
      {
        ':id': {
          $get: (...args: unknown[]) => detailGet(...args),
          $put: vi.fn(),
          $delete: vi.fn(),
          // コメントは本テストの関心外なので、無い状態で固定する。
          comments: { $get: () => Promise.resolve(rpcResponse({ items: [] })), $post: vi.fn() },
        },
      },
    ),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  session.permissions = ['task:read', 'task:write'];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TaskDetail', () => {
  it('requests the task by id and renders its attributes', async () => {
    detailGet.mockResolvedValue(
      rpcResponse(
        makeTask({
          id: 'detail-1',
          title: '詳細タスク',
          description: '詳細の説明',
          status: 'done',
          priority: 'high',
        }),
      ),
    );

    renderAt('/tasks/detail-1');

    const card = await screen.findByTestId('task-detail');
    expect(detailGet).toHaveBeenCalledWith({ param: { id: 'detail-1' } });

    expect(card).toHaveTextContent('詳細タスク');
    expect(card).toHaveTextContent('詳細の説明');
    expect(screen.getByTestId('task-status-badge')).toHaveTextContent('完了');
    expect(screen.getByTestId('task-priority-badge')).toHaveTextContent('高');
  });

  it('shows 編集 and 削除 with task:write', async () => {
    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'detail-1' })));

    renderAt('/tasks/detail-1');

    await screen.findByTestId('task-detail');
    expect(screen.getByRole('link', { name: '編集' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '削除' })).toBeInTheDocument();
  });

  it('is read-only without task:write', async () => {
    session.permissions = ['task:read'];
    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'detail-1' })));

    renderAt('/tasks/detail-1');

    await screen.findByTestId('task-detail');
    expect(screen.queryByRole('link', { name: '編集' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '削除' })).not.toBeInTheDocument();
  });

  it('shows the error state when the task is not found', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 404 }));

    renderAt('/tasks/missing');

    // 共有の QueryClient は失敗した query をリトライする（デフォルト 3 回）ため、長めに待つ。
    expect(
      await screen.findByTestId('task-detail-error', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 20000);
});
