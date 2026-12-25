import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, makeTaskList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const tasksGet = vi.fn();
const detailGet = vi.fn();
const taskDelete = vi.fn();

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
      {
        ':id': {
          $get: (...args: unknown[]) => detailGet(...args),
          $put: vi.fn(),
          $delete: (...args: unknown[]) => taskDelete(...args),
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

describe('TasksPage', () => {
  it('navigates to the create form via 新規作成', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([makeTask()])));
    const user = userEvent.setup();

    renderAt('/tasks');

    await screen.findByRole('list', { name: 'タスク一覧' });

    await user.click(screen.getByRole('link', { name: '新規作成' }));

    await waitFor(() => expect(screen.getByTestId('task-form')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'タスクを作成' })).toBeInTheDocument();
  });

  it('shows 新規作成 with task:write', async () => {
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([makeTask()])));

    renderAt('/tasks');

    await screen.findByRole('list', { name: 'タスク一覧' });
    expect(screen.getByRole('link', { name: '新規作成' })).toBeInTheDocument();
  });

  it('is read-only without task:write but still links to the detail', async () => {
    session.permissions = ['task:read'];
    tasksGet.mockResolvedValue(
      rpcResponse(makeTaskList([makeTask({ id: 'a', title: 'タスクA' })])),
    );

    renderAt('/tasks');

    await screen.findByRole('list', { name: 'タスク一覧' });
    expect(screen.getByRole('link', { name: 'タスクA' })).toHaveAttribute('href', '/tasks/a');
    expect(screen.queryByRole('link', { name: '新規作成' })).not.toBeInTheDocument();
  });

  it('prompts to select a task, then shows the detail next to the list', async () => {
    const taskA = makeTask({ id: 'a', title: 'タスクA', description: 'Aの説明' });
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskA])));
    detailGet.mockResolvedValue(rpcResponse(taskA));
    const user = userEvent.setup();

    renderAt('/tasks');

    expect(await screen.findByText('タスクを選択してください。')).toBeInTheDocument();
    expect(detailGet).not.toHaveBeenCalled();

    await user.click(await screen.findByRole('link', { name: 'タスクA' }));

    expect(await screen.findByRole('region', { name: 'タスク詳細' })).toHaveTextContent('Aの説明');
    expect(detailGet).toHaveBeenCalledWith({ param: { id: 'a' } });
    expect(screen.getByRole('list', { name: 'タスク一覧' })).toBeInTheDocument();
    expect(screen.queryByText('タスクを選択してください。')).not.toBeInTheDocument();
  });

  it('returns to the unselected state after deleting the selected task', async () => {
    const taskA = makeTask({ id: 'a', title: 'タスクA' });
    tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskA])));
    detailGet.mockResolvedValue(rpcResponse(taskA));
    taskDelete.mockImplementation(() => {
      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([])));
      return Promise.resolve(rpcResponse(taskA));
    });
    const user = userEvent.setup();

    renderAt('/tasks/a');

    await user.click(await screen.findByRole('button', { name: '削除' }));
    await user.click(await screen.findByRole('button', { name: '削除する' }));

    expect(await screen.findByText('タスクを選択してください。')).toBeInTheDocument();
    expect(taskDelete).toHaveBeenCalledWith({ param: { id: 'a' } });
    expect(screen.queryByRole('link', { name: 'タスクA' })).not.toBeInTheDocument();
  });
});
