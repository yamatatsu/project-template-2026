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

describe('UserEditPage', () => {
  it('PUTs the selected role with the loaded version and moves to the detail page', async () => {
    const target = makeUser({ id: 'edit-1', userSub: 'user-a', role: 'member' });
    detailGet.mockResolvedValue(rpcResponse(target));
    detailPut.mockResolvedValue(rpcResponse({ ...target, role: 'admin' }));
    const user = userEvent.setup();

    renderAt('/users/edit-1/edit');

    const roleSelect = await screen.findByLabelText('ロール');
    expect(roleSelect).toHaveTextContent('メンバー');
    await user.click(roleSelect);
    await user.click(await screen.findByRole('option', { name: '管理者' }));
    await user.click(screen.getByRole('button', { name: '更新' }));

    expect(await screen.findByRole('heading', { name: 'ユーザー詳細' })).toBeInTheDocument();
    expect(detailPut).toHaveBeenCalledExactlyOnceWith({
      param: { id: 'edit-1' },
      json: { role: 'admin', expectedVersion: 1 },
    });
  });

  it.each([
    {
      name: 'version conflict',
      status: 409,
      body: { error: 'Version conflict', entity: 'user', id: 'edit-1' },
      message: '他の変更と競合しました。最新の状態を読み込み直してください。',
    },
    {
      name: 'self demotion',
      status: 403,
      body: { error: 'forbidden', reason: 'self-demotion-forbidden' },
      message: '自分自身を管理者から降格することはできません。',
    },
    {
      name: 'missing permission',
      status: 403,
      body: { error: 'forbidden' },
      message: 'ロールを変更する権限がありません。',
    },
    {
      name: 'server error',
      status: 500,
      body: { error: 'internal server error' },
      message: 'ロールの変更に失敗しました',
    },
  ])('shows the reason and stays on the form ($name)', async ({ status, body, message }) => {
    detailGet.mockResolvedValue(rpcResponse(makeUser({ id: 'edit-1' })));
    detailPut.mockResolvedValue(rpcResponse(body, { ok: false, status }));
    const user = userEvent.setup();

    renderAt('/users/edit-1/edit');

    await user.click(await screen.findByRole('button', { name: '更新' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('heading', { name: 'ロールを変更' })).toBeInTheDocument();
  });
});
