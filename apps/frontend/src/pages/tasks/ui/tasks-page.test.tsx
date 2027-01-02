import { screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTask, makeTaskList, rpcResponse } from '@/__tests__/fixtures';
import { renderAt } from '@/__tests__/render-route';

const tasksGet = vi.fn();
const detailGet = vi.fn();
const taskDelete = vi.fn();

// 権限による見え方の差を検証するため、permissions をテストごとに差し替える。
const { session } = vi.hoisted(() => ({ session: { permissions: [] as string[] } }));

// 画面の読み込みが終わらない状態を作るため、テストが読み込みを止められるようにする。
const { filesPage } = vi.hoisted(() => ({ filesPage: Promise.withResolvers<void>() }));
vi.mock('@/pages/files', async () => {
  await filesPage.promise;
  return { FilesPage: () => <p>ファイルの画面</p> };
});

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
          // コメントは本テストの関心外なので、無い状態で固定する。
          comments: { $get: () => Promise.resolve(rpcResponse({ items: [] })), $post: vi.fn() },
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

  describe('switching tasks around a deletion', () => {
    const taskA = makeTask({ id: 'a', title: 'タスクA' });
    const taskB = makeTask({ id: 'b', title: 'タスクB', description: 'Bの説明' });

    beforeEach(() => {
      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskA, taskB])));
      detailGet.mockImplementation(({ param }: { param: { id: string } }) =>
        Promise.resolve(rpcResponse(param.id === 'a' ? taskA : taskB)),
      );
    });

    async function openTask(user: UserEvent, title: string) {
      await user.click(await screen.findByRole('link', { name: title }));
      await waitFor(() =>
        expect(screen.getByRole('region', { name: 'タスク詳細' })).toHaveTextContent(title),
      );
    }

    /** B を取得済みにしてから A を開き、削除を実行する。ダイアログは開いたまま。 */
    async function deleteTaskA(user: UserEvent) {
      renderAt('/tasks/b');
      await openTask(user, 'タスクA');
      await user.click(screen.getByRole('button', { name: '削除' }));
      await user.click(await screen.findByRole('button', { name: '削除する' }));
    }

    it('keeps the other task open when the deletion finishes after switching', async () => {
      const deletion = Promise.withResolvers<unknown>();
      taskDelete.mockReturnValue(deletion.promise);
      const user = userEvent.setup();

      await deleteTaskA(user);
      await user.click(screen.getByRole('button', { name: 'キャンセル' }));
      await openTask(user, 'タスクB');

      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskB])));
      deletion.resolve(rpcResponse(taskA));

      await waitFor(() =>
        expect(screen.queryByRole('link', { name: 'タスクA' })).not.toBeInTheDocument(),
      );
      // 画面遷移が起きる場合は一覧の更新の後なので、少し待ってから確かめる。
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(screen.getByRole('region', { name: 'タスク詳細' })).toHaveTextContent('Bの説明');
    });

    it('leaves the deleted task when it was reopened before the deletion finished', async () => {
      const deletion = Promise.withResolvers<unknown>();
      taskDelete.mockReturnValue(deletion.promise);
      const user = userEvent.setup();

      await deleteTaskA(user);
      await user.click(screen.getByRole('button', { name: 'キャンセル' }));
      await openTask(user, 'タスクB');
      await openTask(user, 'タスクA');

      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskB])));
      deletion.resolve(rpcResponse(taskA));

      expect(await screen.findByText('タスクを選択してください。')).toBeInTheDocument();
    });

    it('leaves the edit page of the deleted task', async () => {
      const deletion = Promise.withResolvers<unknown>();
      taskDelete.mockReturnValue(deletion.promise);
      const user = userEvent.setup();

      await deleteTaskA(user);
      await user.click(screen.getByRole('button', { name: 'キャンセル' }));
      await user.click(screen.getByRole('link', { name: '編集' }));
      await screen.findByRole('heading', { name: 'タスクを編集' });

      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskB])));
      deletion.resolve(rpcResponse(taskA));

      expect(await screen.findByText('タスクを選択してください。')).toBeInTheDocument();
    });

    it('does not cancel a navigation in progress when the deletion finishes', async () => {
      session.permissions = ['task:read', 'task:write', 'file:read'];
      const deletion = Promise.withResolvers<unknown>();
      taskDelete.mockReturnValue(deletion.promise);
      const user = userEvent.setup();

      await deleteTaskA(user);
      await user.click(screen.getByRole('button', { name: 'キャンセル' }));
      await user.click(screen.getByRole('link', { name: 'ファイル' }));

      tasksGet.mockResolvedValue(rpcResponse(makeTaskList([taskB])));
      deletion.resolve(rpcResponse(taskA));
      await waitFor(() =>
        expect(screen.queryByRole('link', { name: 'タスクA' })).not.toBeInTheDocument(),
      );
      filesPage.resolve();

      expect(await screen.findByText('ファイルの画面')).toBeInTheDocument();
    });

    it('does not carry a failed deletion over to the next task', async () => {
      taskDelete.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));
      const user = userEvent.setup();

      await deleteTaskA(user);
      expect(await screen.findByText('タスクの削除に失敗しました')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'キャンセル' }));
      await openTask(user, 'タスクB');
      await user.click(screen.getByRole('button', { name: '削除' }));

      expect(await screen.findByRole('dialog')).toHaveTextContent('「タスクB」を削除します');
      expect(screen.queryByText('タスクの削除に失敗しました')).not.toBeInTheDocument();
    });
  });
});
