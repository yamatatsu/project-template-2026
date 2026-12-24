import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, makeTaskList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const tasksGet = vi.fn();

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
      { $get: (...args: unknown[]) => tasksGet(...args), $post: vi.fn() },
      { ':id': { $get: vi.fn(), $put: vi.fn(), $delete: vi.fn() } },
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

describe('TasksPage', () => {
  it('navigates to the create form via 新規作成', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([makeTask()])));
    const user = userEvent.setup();

    renderAt('/tasks');

    await screen.findByTestId('tasks-table');

    await user.click(screen.getByRole('link', { name: '新規作成' }));

    await waitFor(() => expect(screen.getByTestId('task-form')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'タスクを作成' })).toBeInTheDocument();
  });

  it('shows write controls with task:write', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([makeTask()])));

    renderAt('/tasks');

    await screen.findByTestId('tasks-table');
    expect(screen.getByRole('link', { name: '新規作成' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '操作' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '編集' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '削除' })).toBeInTheDocument();
  });

  it('is read-only without task:write but still links to the detail', async () => {
    session.permissions = ['task:read'];
    tasksGet.mockResolvedValue(
      rpcResponse(makeTaskList([makeTask({ id: 'a', title: 'タスクA' })])),
    );

    renderAt('/tasks');

    await screen.findByTestId('tasks-table');
    expect(screen.getByRole('link', { name: 'タスクA' })).toHaveAttribute('href', '/tasks/a');
    expect(screen.queryByRole('link', { name: '新規作成' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '編集' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '削除' })).not.toBeInTheDocument();
  });
});
