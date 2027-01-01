import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { makeTaskComment, rpcResponse } from '@/__tests__/fixtures';

import { TaskComments } from './task-comments';

const commentsGet = vi.fn();
const commentsPost = vi.fn();
const { session } = vi.hoisted(() => ({ session: { permissions: [] as string[] } }));

vi.mock('@/shared/api', () => ({
  client: {
    me: {
      $get: () =>
        Promise.resolve(
          rpcResponse({
            userSub: 'me',
            email: 'me@example.com',
            permissions: session.permissions,
          }),
        ),
    },
    tasks: {
      ':id': {
        comments: {
          $get: (...args: unknown[]) => commentsGet(...args),
          $post: (...args: unknown[]) => commentsPost(...args),
        },
      },
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  session.permissions = ['task:read', 'comment:write'];
  commentsGet.mockResolvedValue(rpcResponse({ items: [] }));
});

function renderComments() {
  // 失敗の表示を待たずに確かめるため、再試行しない。
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TaskComments taskId="task-1" />
    </QueryClientProvider>,
  );
}

const findInput = () => screen.findByRole('textbox', { name: 'コメントを入力' });
const clickSubmit = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: '投稿' }));

describe('TaskComments', () => {
  it('shows how many characters have been typed', async () => {
    const user = userEvent.setup();
    renderComments();

    await user.type(await findInput(), 'あいう');

    expect(screen.getByText('3 / 2000 文字')).toBeInTheDocument();
  });

  it('lists the comments in the order of the response and marks only mine', async () => {
    commentsGet.mockResolvedValue(
      rpcResponse({
        items: [
          makeTaskComment({ id: 'a', body: '先のコメント', createdByUserSub: 'someone' }),
          makeTaskComment({ id: 'b', body: '後のコメント', createdByUserSub: 'me' }),
        ],
      }),
    );

    renderComments();

    const items = await screen.findAllByRole('listitem');
    expect(commentsGet).toHaveBeenCalledWith({ param: { id: 'task-1' } });
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('先のコメント');
    expect(items[0]).toHaveTextContent('someone');
    expect(items[1]).toHaveTextContent('後のコメント');
    await waitFor(() => expect(items[1]).toHaveTextContent('自分'));
    expect(items[0]).not.toHaveTextContent('自分');
    expect(screen.queryByText('コメントはまだありません。')).not.toBeInTheDocument();
  });

  it('shows an error instead of the empty message when the list cannot be loaded', async () => {
    commentsGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));

    renderComments();

    expect(await screen.findByText('コメントの取得に失敗しました')).toBeInTheDocument();
    expect(screen.queryByText('コメントはまだありません。')).not.toBeInTheDocument();
  });

  it('hides the form without comment:write', async () => {
    session.permissions = ['task:read'];

    renderComments();

    expect(await screen.findByText('コメントはまだありません。')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '投稿' })).not.toBeInTheDocument();
  });

  it('posts the body as entered, clears the input and reloads the list', async () => {
    const created = makeTaskComment({ body: '  こんにちは ' });
    commentsPost.mockImplementation(() => {
      commentsGet.mockResolvedValue(rpcResponse({ items: [created] }));
      return Promise.resolve(rpcResponse(created, { status: 201 }));
    });
    const user = userEvent.setup();
    renderComments();

    await user.type(await findInput(), '  こんにちは ');
    await clickSubmit(user);

    expect(await screen.findByRole('listitem')).toHaveTextContent('こんにちは');
    expect(await findInput()).toHaveValue('');
    expect(commentsPost.mock.calls).toEqual([
      [{ param: { id: 'task-1' }, json: { body: '  こんにちは ' } }],
    ]);
  });

  it('shows the posted comment even if it was posted before the first load finished', async () => {
    const firstLoad = Promise.withResolvers<unknown>();
    commentsGet.mockReturnValueOnce(firstLoad.promise);
    const created = makeTaskComment({ body: '読み込み中の投稿' });
    commentsPost.mockImplementation(() => {
      commentsGet.mockResolvedValue(rpcResponse({ items: [created] }));
      return Promise.resolve(rpcResponse(created, { status: 201 }));
    });
    const user = userEvent.setup();
    renderComments();

    await user.type(await findInput(), '読み込み中の投稿');
    await clickSubmit(user);
    await waitFor(async () => expect(await findInput()).toHaveValue(''));
    // 投稿より前に DB を読んだ応答が、後から届く。
    firstLoad.resolve(rpcResponse({ items: [] }));

    expect(await screen.findByRole('listitem')).toHaveTextContent('読み込み中の投稿');
  });

  it.each([
    { name: 'blank', body: ' \n　', message: 'コメントを入力してください' },
    {
      name: 'too long',
      body: 'a'.repeat(2001),
      message: 'コメントは2000文字以内で入力してください',
    },
  ])('explains a $name comment and does not post it', async ({ body, message }) => {
    const user = userEvent.setup();
    renderComments();

    await user.click(await findInput());
    await user.paste(body);
    await clickSubmit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(await findInput()).toHaveValue(body);
    expect(commentsPost).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'the API rejects it',
      fail: () => Promise.resolve(rpcResponse(null, { ok: false, status: 409 })),
    },
    { name: 'the network fails', fail: () => Promise.reject(new TypeError('Failed to fetch')) },
  ])('shows an error and keeps the input when $name', async ({ fail }) => {
    commentsPost.mockImplementation(fail);
    const user = userEvent.setup();
    renderComments();

    await user.type(await findInput(), '残したい内容');
    await clickSubmit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('コメントの投稿に失敗しました');
    expect(await findInput()).toHaveValue('残したい内容');
  });

  it('does not post twice while sending', async () => {
    const posting = Promise.withResolvers<unknown>();
    commentsPost.mockReturnValue(posting.promise);
    const user = userEvent.setup();
    renderComments();

    await user.type(await findInput(), '一度だけ');
    await clickSubmit(user);
    await waitFor(() => expect(screen.getByRole('button', { name: '投稿' })).toBeDisabled());
    await clickSubmit(user);

    expect(commentsPost).toHaveBeenCalledTimes(1);
    posting.resolve(rpcResponse(makeTaskComment(), { status: 201 }));
    await waitFor(async () => expect(await findInput()).toHaveValue(''));
  });
});
