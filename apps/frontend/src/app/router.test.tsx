import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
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
}

/** サイドメニューに出ている項目のラベル一覧。 */
function navLabels() {
  return screen
    .getAllByRole('link')
    .map((link) => link.textContent)
    .filter((label): label is string => label !== null);
}

describe('admin', () => {
  it('shows every nav item', async () => {
    renderAt('/');

    await screen.findByRole('link', { name: 'ユーザー' });
    expect(navLabels()).toEqual(['タスク', 'タスク管理', 'ファイル', 'ユーザー']);
  });

  it('highlights the タスク管理 nav item on /tasks', async () => {
    renderAt('/tasks');

    const tasksLink = await screen.findByRole('link', { name: 'タスク管理' });
    const usersLink = screen.getByRole('link', { name: 'ユーザー' });

    await waitFor(() => expect(tasksLink).toHaveAttribute('data-active'));
    expect(usersLink).not.toHaveAttribute('data-active');
  });

  it('highlights the ユーザー nav item on /users', async () => {
    renderAt('/users');

    const usersLink = await screen.findByRole('link', { name: 'ユーザー' });
    const tasksLink = screen.getByRole('link', { name: 'タスク管理' });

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

  it('is sent back to the top page from /tasks', async () => {
    renderAt('/tasks');

    // AdminGuard がトップへ送り返すので、管理側のタスク一覧は描画されない。
    await screen.findByRole('heading', { name: 'タスク一覧' });
    expect(screen.queryByTestId('tasks-table')).not.toBeInTheDocument();
  });

  it('is sent back to the top page from /users', async () => {
    renderAt('/users');

    await screen.findByRole('heading', { name: 'タスク一覧' });
    expect(screen.queryByRole('heading', { name: 'ユーザー' })).not.toBeInTheDocument();
  });
});
