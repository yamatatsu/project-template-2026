import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeUser, makeUserList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const usersGet = vi.fn();
const detailGet = vi.fn();
const detailPut = vi.fn();

vi.mock('@/shared/api', () => ({
  client: {
    me: {
      $get: () =>
        Promise.resolve(
          rpcResponse({
            userSub: 'test-user',
            email: 'test@example.com',
            permissions: ['task:write', 'user:read', 'user:write'],
          }),
        ),
    },
    users: Object.assign(
      { $get: (...args: unknown[]) => usersGet(...args) },
      {
        ':id': {
          $get: (...args: unknown[]) => detailGet(...args),
          $put: (...args: unknown[]) => detailPut(...args),
        },
      },
    ),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('UsersPage', () => {
  it('renders a row per user with the role and links to detail and edit', async () => {
    usersGet.mockResolvedValue(
      rpcResponse(
        makeUserList([
          makeUser({ id: 'a', userSub: 'user-a', role: 'admin' }),
          makeUser({ id: 'b', userSub: 'user-b', role: 'member' }),
        ]),
      ),
    );

    renderAt('/users');

    expect(await screen.findByRole('link', { name: 'user-a' })).toHaveAttribute('href', '/users/a');
    expect(screen.getByRole('row', { name: /user-a/ })).toHaveTextContent('管理者');
    expect(screen.getByRole('row', { name: /user-b/ })).toHaveTextContent('メンバー');
    expect(
      screen.getAllByRole('link', { name: 'ロール変更' }).map((link) => link.getAttribute('href')),
    ).toEqual(['/users/a/edit', '/users/b/edit']);
  });

  it('requests the next page when 次へ is clicked', async () => {
    usersGet.mockResolvedValue(rpcResponse(makeUserList([makeUser()], 25)));
    const user = userEvent.setup();

    renderAt('/users');

    await user.click(await screen.findByRole('button', { name: '次へ' }));

    expect(usersGet).toHaveBeenLastCalledWith({ query: { page: '2', pageSize: '20' } });
  });

  it('shows the error state when the request fails', async () => {
    usersGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));

    renderAt('/users');

    // 共有の QueryClient は失敗した query をリトライする（デフォルト 3 回）ため、長めに待つ。
    expect(
      await screen.findByText('ユーザー一覧の取得に失敗しました', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 20000);
});
