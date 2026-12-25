import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTaskList, makeUserList, rpcResponse } from '@/__tests__/fixtures';

import { routeTree } from './router';

// role によって到達できる画面とサイドメニューの項目が変わるので、セッションの permissions を
// テストごとに差し替えられるようにする（vi.mock のファクトリは巻き上げられるので vi.hoisted で共有）。
const { session } = vi.hoisted(() => ({
  session: { permissions: [] as string[] },
}));

const ADMIN_PERMISSIONS = [
  'task:read',
  'task:write',
  'file:read',
  'file:write',
  'user:read',
  'user:write',
];
const MEMBER_PERMISSIONS = ['task:read', 'file:read'];

// 一覧の中身は本テストの関心外なので空配列で十分。
vi.mock('@/shared/api', () => ({
  client: {
    me: {
      $get: () =>
        Promise.resolve(
          rpcResponse({
            userSub: 'test-user',
            email: 'test@example.com',
            permissions: session.permissions,
            rootFileNodeId: '00000000-0000-0000-0000-000000000000',
          }),
        ),
    },
    tasks: Object.assign(
      { $get: () => Promise.resolve(rpcResponse(makeTaskList([]))), $post: vi.fn() },
      { ':id': { $get: vi.fn(), $put: vi.fn(), $delete: vi.fn() } },
    ),
    users: Object.assign(
      { $get: () => Promise.resolve(rpcResponse(makeUserList([]))) },
      { ':id': { $get: vi.fn(), $put: vi.fn() } },
    ),
  },
}));

// /files の中身（SVAR File Manager）は重く、ここの関心はルーティングとメニューだけなので差し替える。
vi.mock('@/widgets/file-manager', () => ({
  FileManagerWidget: () => <div data-testid="file-manager" />,
}));

beforeEach(() => {
  vi.clearAllMocks();
  session.permissions = ADMIN_PERMISSIONS;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderAt(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

/** サイドメニューに出ている項目のラベル一覧。 */
function navLabels() {
  // 画面本体のリンク（「新規作成」など）を拾わないよう、サイドメニューのリストに絞る。
  return within(screen.getByRole('list'))
    .getAllByRole('link')
    .map((link) => link.textContent)
    .filter((label): label is string => label !== null);
}

it('redirects / to /tasks', async () => {
  const router = renderAt('/');

  await screen.findByRole('heading', { name: 'タスク' });
  expect(router.state.location.pathname).toBe('/tasks');
});

describe('admin', () => {
  it('shows every nav item', async () => {
    renderAt('/');

    await screen.findByRole('link', { name: 'ユーザー' });
    expect(navLabels()).toEqual(['タスク', 'ファイル', 'ユーザー']);
  });

  it.each(['/tasks', '/tasks/new'])('highlights the タスク nav item on %s', async (path) => {
    renderAt(path);

    const tasksLink = await screen.findByRole('link', { name: 'タスク' });
    const usersLink = screen.getByRole('link', { name: 'ユーザー' });

    await waitFor(() => expect(tasksLink).toHaveAttribute('data-active'));
    expect(usersLink).not.toHaveAttribute('data-active');
  });

  it('highlights the ユーザー nav item on /users', async () => {
    renderAt('/users');

    const usersLink = await screen.findByRole('link', { name: 'ユーザー' });
    const tasksLink = screen.getByRole('link', { name: 'タスク' });

    await waitFor(() => expect(usersLink).toHaveAttribute('data-active'));
    expect(tasksLink).not.toHaveAttribute('data-active');
  });

  it('renders /files', async () => {
    renderAt('/files');

    expect(await screen.findByTestId('file-manager')).toBeInTheDocument();
  });
});

describe('member', () => {
  beforeEach(() => {
    session.permissions = MEMBER_PERMISSIONS;
  });

  it('shows only the nav items its permissions allow', async () => {
    renderAt('/');

    await screen.findByRole('link', { name: 'ファイル' });
    expect(navLabels()).toEqual(['タスク', 'ファイル']);
  });

  it('renders /files', async () => {
    renderAt('/files');

    expect(await screen.findByTestId('file-manager')).toBeInTheDocument();
  });

  it.each(['/tasks/new', '/tasks/a/edit', '/users'])(
    'is sent back to the task list from %s',
    async (path) => {
      const router = renderAt(path);

      await screen.findByRole('heading', { name: 'タスク' });
      expect(router.state.location.pathname).toBe('/tasks');
    },
  );
});
