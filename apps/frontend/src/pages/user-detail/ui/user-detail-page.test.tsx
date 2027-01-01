import { focusManager } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

    expect(await screen.findByText('ユーザーが見つかりませんでした。')).toBeInTheDocument();
  });

  it('shows the error state when the id is malformed', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 400 }));

    renderAt('/users/detail-1');

    expect(await screen.findByTestId('user-detail-error')).toBeInTheDocument();
  });

  it('can retry when the user cannot be loaded', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    const user = userEvent.setup();
    renderAt('/users/detail-1');
    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('ユーザーを取得できませんでした。', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('user-detail-error')).not.toBeInTheDocument();

    detailGet.mockResolvedValue(rpcResponse(makeUser({ id: 'detail-1', userSub: 'user-a' })));
    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(await screen.findByTestId('user-detail')).toHaveTextContent('user-a');
  }, 20000);

  it('keeps the detail when reloading the user fails', async () => {
    detailGet.mockResolvedValue(rpcResponse(makeUser({ id: 'detail-1', userSub: 'user-a' })));
    renderAt('/users/detail-1');
    await screen.findByTestId('user-detail');

    // タブを離れて戻ると、裏で取り直しが走る。
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('ユーザーの最新の内容を取得できませんでした', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('user-detail')).toHaveTextContent('user-a');
  }, 20000);
});
