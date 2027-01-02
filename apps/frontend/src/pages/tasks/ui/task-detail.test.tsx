import { focusManager } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  focusManager.setFocused(undefined);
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

    expect(await screen.findByTestId('task-detail-error')).toBeInTheDocument();
  });

  it('shows the error state when the id is malformed', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 400 }));

    renderAt('/tasks/not-a-uuid');

    expect(await screen.findByTestId('task-detail-error')).toBeInTheDocument();
  });

  it('can retry when the task cannot be loaded', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    const user = userEvent.setup();
    renderAt('/tasks/detail-1');
    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('タスクを取得できませんでした。', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('task-detail-error')).not.toBeInTheDocument();

    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'detail-1', title: '詳細タスク' })));
    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(await screen.findByTestId('task-detail')).toHaveTextContent('詳細タスク');
  }, 20000);

  it('keeps the detail and a comment being written when reloading the task fails', async () => {
    session.permissions = ['task:read', 'comment:write'];
    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'detail-1', title: '詳細タスク' })));
    const user = userEvent.setup();
    renderAt('/tasks/detail-1');
    await user.type(await screen.findByRole('textbox', { name: 'コメントを入力' }), '書きかけ');

    // タブを離れて戻ると、裏で取り直しが走る。
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('タスクの最新の内容を取得できませんでした', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('task-detail')).toHaveTextContent('詳細タスク');
    expect(screen.getByRole('textbox', { name: 'コメントを入力' })).toHaveValue('書きかけ');
  }, 20000);
});
