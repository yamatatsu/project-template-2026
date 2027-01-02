import { focusManager } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';
import { type Task } from '@/entities/task';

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
            permissions: ['task:read', 'task:write', 'user:read', 'user:write'],
          }),
        ),
    },
    tasks: Object.assign(
      { $get: vi.fn(), $post: vi.fn() },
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

describe('TaskEditPage', () => {
  it('sends the version the edit started from, even after a refetch brings a newer one', async () => {
    const original = makeTask({ id: 'edit-1', title: '元のタイトル' });
    detailGet.mockResolvedValue(rpcResponse(original));
    detailPut.mockResolvedValue(rpcResponse(null, { ok: false, status: 409 }));
    const user = userEvent.setup();
    renderAt('/tasks/edit-1/edit');
    const title = await screen.findByLabelText('タイトル');
    await user.clear(title);
    await user.type(title, '書きかけ');

    await refetchAs(updatedByOther(original));
    await user.click(screen.getByRole('button', { name: '更新' }));

    expect(
      await screen.findByText('他の変更と競合しました。最新の状態を読み込み直してください。'),
    ).toBeInTheDocument();
    expect(detailPut.mock.calls[0]?.[0]).toMatchObject({
      json: { title: '書きかけ', expectedVersion: 1 },
    });
  });

  it('takes both the values and the version from a refetch while the form is untouched', async () => {
    const original = makeTask({ id: 'edit-1', title: '元のタイトル' });
    detailGet.mockResolvedValue(rpcResponse(original));
    detailPut.mockResolvedValue(rpcResponse(original));
    const user = userEvent.setup();
    renderAt('/tasks/edit-1/edit');
    const title = await screen.findByLabelText('タイトル');

    await refetchAs(updatedByOther(original));
    await waitFor(() => expect(title).toHaveValue('他の人のタイトル'));
    await user.click(screen.getByRole('button', { name: '更新' }));

    await waitFor(() => expect(detailPut).toHaveBeenCalledTimes(1));
    expect(detailPut.mock.calls[0]?.[0]).toMatchObject({
      json: { title: '他の人のタイトル', expectedVersion: 2 },
    });
  });

  it('keeps the title being written when reloading the task fails', async () => {
    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'edit-1', title: '元のタイトル' })));
    const user = userEvent.setup();
    renderAt('/tasks/edit-1/edit');
    const title = await screen.findByLabelText('タイトル');
    await user.clear(title);
    await user.type(title, '書きかけ');

    // タブを離れて戻ると、裏で取り直しが走る。
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('タスクの最新の内容を取得できませんでした', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('タイトル')).toHaveValue('書きかけ');
  }, 20000);

  it('shows the error state when the id is malformed', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 400 }));

    renderAt('/tasks/edit-1/edit');

    expect(await screen.findByTestId('task-edit-error')).toBeInTheDocument();
  });

  it('can retry when the task cannot be loaded', async () => {
    detailGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
    const user = userEvent.setup();
    renderAt('/tasks/edit-1/edit');
    // 既定の再試行が尽きるまで待つ。
    expect(
      await screen.findByText('タスクを取得できませんでした。', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('task-edit-error')).not.toBeInTheDocument();

    detailGet.mockResolvedValue(rpcResponse(makeTask({ id: 'edit-1', title: '元のタイトル' })));
    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(await screen.findByLabelText('タイトル')).toHaveValue('元のタイトル');
  }, 20000);
});

function updatedByOther(task: Task): Task {
  return { ...task, title: '他の人のタイトル', meta: { ...task.meta, version: 2 } };
}

/** タブを離れて戻ったときの、裏での取り直しを起こし、応答が読まれるまで待つ。 */
async function refetchAs(task: Task): Promise<void> {
  const response = rpcResponse(task);
  const json = vi.spyOn(response, 'json');
  detailGet.mockResolvedValue(response);
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await waitFor(() => expect(json).toHaveBeenCalled());
}
