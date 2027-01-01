import { focusManager } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, makeTaskList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const tasksGet = vi.fn();

vi.mock('@/shared/api', () => ({
  client: {
    me: {
      $get: () =>
        Promise.resolve(
          rpcResponse({
            userSub: 'test-user',
            email: 'test@example.com',
            permissions: ['task:read', 'task:write'],
          }),
        ),
    },
    tasks: Object.assign(
      { $get: (...args: unknown[]) => tasksGet(...args), $post: vi.fn() },
      { ':id': { $get: vi.fn(), $put: vi.fn(), $delete: vi.fn() } },
    ),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TaskList', () => {
  it('renders a card per task with title link and badges', async () => {
    tasksGet.mockResolvedValue(
      rpcResponse(
        makeTaskList([
          makeTask({ id: 'a', title: 'タスクA', status: 'todo', priority: 'high' }),
          makeTask({ id: 'b', title: 'タスクB', status: 'done', priority: 'low' }),
        ]),
      ),
    );

    renderAt('/tasks');

    await screen.findByRole('list', { name: 'タスク一覧' });

    const linkA = screen.getByRole('link', { name: 'タスクA' });
    expect(linkA).toHaveAttribute('href', '/tasks/a');
    expect(screen.getByRole('link', { name: 'タスクB' })).toHaveAttribute('href', '/tasks/b');

    expect(screen.getAllByTestId('task-status-badge')).toHaveLength(2);
    expect(screen.getAllByTestId('task-priority-badge')).toHaveLength(2);
    expect(screen.getByText('未着手')).toBeInTheDocument();
    expect(screen.getByText('完了')).toBeInTheDocument();
    expect(screen.getByText('高')).toBeInTheDocument();
    expect(screen.getByText('低')).toBeInTheDocument();
  });

  it('shows the empty state for an empty list', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([])));

    renderAt('/tasks');

    expect(await screen.findByTestId('task-list-empty')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'タスク一覧' })).not.toBeInTheDocument();
  });

  it('requests the next page when 次へ is clicked', async () => {
    // 全 25 件・pageSize 20 → 2 ページ構成。1 ページ目は 20 件返す。
    tasksGet.mockResolvedValue(
      rpcResponse(
        makeTaskList(
          Array.from({ length: 20 }, (_, i) => makeTask({ id: `task-${i}`, title: `タスク${i}` })),
          25,
        ),
      ),
    );
    const user = userEvent.setup();

    renderAt('/tasks');

    await screen.findByRole('list', { name: 'タスク一覧' });
    expect(tasksGet).toHaveBeenLastCalledWith({ query: { page: '1', pageSize: '20' } });
    expect(screen.getByText('1 / 2 ページ')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前へ' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '次へ' }));

    expect(tasksGet).toHaveBeenLastCalledWith({ query: { page: '2', pageSize: '20' } });
  });

  it('keeps the current page and marks the selected card when a task is opened', async () => {
    tasksGet.mockImplementation(({ query }: { query: { page: string } }) =>
      Promise.resolve(
        rpcResponse(
          makeTaskList([makeTask({ id: `p${query.page}`, title: `${query.page}ページ目` })], 25),
        ),
      ),
    );
    const user = userEvent.setup();

    renderAt('/tasks');

    await user.click(await screen.findByRole('button', { name: '次へ' }));
    const link = await screen.findByRole('link', { name: '2ページ目' });
    expect(link).not.toHaveAttribute('aria-current');
    await user.click(link);

    await waitFor(() =>
      expect(screen.getByRole('link', { name: '2ページ目' })).toHaveAttribute(
        'aria-current',
        'page',
      ),
    );
    expect(screen.getByText('2 / 2 ページ')).toBeInTheDocument();
  });

  it('goes back to the last page when the current page no longer exists', async () => {
    // 2 ページ目を開いたら、ほかの人の削除で全体が 1 ページに減っていた状況。
    tasksGet.mockImplementation(({ query }: { query: { page: string } }) =>
      Promise.resolve(
        rpcResponse(query.page === '1' ? makeTaskList([makeTask()], 21) : makeTaskList([], 20)),
      ),
    );
    const user = userEvent.setup();

    renderAt('/tasks');

    await user.click(await screen.findByRole('button', { name: '次へ' }));

    expect(await screen.findByRole('link', { name: 'サンプルタスク' })).toBeInTheDocument();
    expect(screen.getByText('1 / 2 ページ')).toBeInTheDocument();
  });

  it('shows the error state when the request fails', async () => {
    tasksGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));

    renderAt('/tasks');

    // 共有の QueryClient は失敗した query をリトライする（デフォルト 3 回）ため、長めに待つ。
    expect(
      await screen.findByTestId('task-list-error', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 20000);

  it('returns to the previous page when the next page cannot be loaded', async () => {
    tasksGet.mockImplementation(({ query }: { query: { page: string } }) =>
      Promise.resolve(
        query.page === '1'
          ? rpcResponse(makeTaskList([makeTask({ title: 'タスクA' })], 25))
          : rpcResponse(null, { ok: false, status: 500 }),
      ),
    );
    const user = userEvent.setup();
    renderAt('/tasks');
    await user.click(await screen.findByRole('button', { name: '次へ' }));

    // 既定の再試行が尽きるまで待つ。
    await user.click(
      await screen.findByRole('button', { name: '前のページへ戻る' }, { timeout: 15000 }),
    );

    expect(await screen.findByText('1 / 2 ページ')).toBeInTheDocument();
  }, 20000);

  it('keeps the list when reloading it fails', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([makeTask({ title: 'タスクA' })], 25)));
    renderAt('/tasks');
    await screen.findByRole('link', { name: 'タスクA' });

    // タブを離れて戻ると、裏で取り直しが走る。
    tasksGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    expect(
      await screen.findByText(
        'タスク一覧の最新の内容を取得できませんでした',
        {},
        { timeout: 15000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'タスクA' })).toBeInTheDocument();
  }, 20000);

  it('reports a failed reload even when the list is empty', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([])));
    renderAt('/tasks');
    await screen.findByTestId('task-list-empty');

    // タブを離れて戻ると、裏で取り直しが走る。
    tasksGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText(
        'タスク一覧の最新の内容を取得できませんでした',
        {},
        { timeout: 15000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('task-list-empty')).toBeInTheDocument();
  }, 20000);
});
