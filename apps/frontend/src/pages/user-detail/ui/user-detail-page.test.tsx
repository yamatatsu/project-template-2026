import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeUser, rpcResponse } from '@/__tests__/fixtures';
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

describe('UserDetailPage', () => {
  it('requests the user by id and renders its attributes', async () => {
    detailGet.mockResolvedValue(
      rpcResponse(makeUser({ id: 'detail-1', userSub: 'user-a', role: 'admin' })),
    );

    renderAt('/users/detail-1');

    const card = await screen.findByTestId('user-detail');
    expect(detailGet).toHaveBeenCalledWith({ param: { id: 'detail-1' } });
    expect(card).toHaveTextContent('user-a');
    expect(card).toHaveTextContent('管理者');
    expect(screen.getByRole('link', { name: 'ロール変更' })).toHaveAttribute(
      'href',
      '/users/detail-1/edit',
    );
  });

  it('shows the error state when the user is not found', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 404 }));

    renderAt('/users/missing');

    // 共有の QueryClient は失敗した query をリトライする（デフォルト 3 回）ため、長めに待つ。
    expect(
      await screen.findByText('ユーザーが見つかりませんでした。', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 20000);
});
