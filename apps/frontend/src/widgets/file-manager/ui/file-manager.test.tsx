import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

import { rpcResponse } from '@/__tests__/fixtures';

import { FileManagerWidget } from './file-manager';

type InterceptHandler = (ev: unknown) => unknown;
type FakeApi = { intercept: (action: string, handler: InterceptHandler) => void };
type CapturedProps = { readonly: boolean; init: (api: FakeApi) => void };

const { session, captured, filesPost } = vi.hoisted(() => ({
  session: { permissions: [] as string[] },
  captured: { props: null as CapturedProps | null },
  filesPost: vi.fn(),
}));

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
    files: { $get: () => Promise.resolve(rpcResponse([])), $post: filesPost },
  },
}));

// SVAR の widget 本体は差し替え、こちらが渡す props だけを観測する。readonly が実際にどの
// メニュー項目を落とすかは widget の担当なので、ここでは検証しない。
vi.mock('@svar-ui/react-filemanager', () => ({
  Filemanager: (props: CapturedProps) => {
    captured.props = props;
    return <div data-testid="filemanager" data-readonly={String(props.readonly)} />;
  },
  Willow: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

function renderWidget() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <FileManagerWidget />
    </QueryClientProvider>,
  );
}

/** widget がマウント時に張った intercept ハンドラを、アクション名で引けるようにする。 */
function registeredHandlers(): Map<string, InterceptHandler> {
  const handlers = new Map<string, InterceptHandler>();
  if (!captured.props) throw new Error('Filemanager was not rendered');
  captured.props.init({ intercept: (action, handler) => handlers.set(action, handler) });
  return handlers;
}

beforeEach(() => {
  vi.clearAllMocks();
  captured.props = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('renders read-only without file:write', async () => {
  session.permissions = ['task:read', 'file:read'];

  renderWidget();

  expect(await screen.findByTestId('filemanager')).toHaveAttribute('data-readonly', 'true');
});

it('renders writable with file:write', async () => {
  session.permissions = ['task:read', 'task:write', 'file:read', 'file:write'];

  renderWidget();

  expect(await screen.findByTestId('filemanager')).toHaveAttribute('data-readonly', 'false');
});

// readonly が落とすのはメニューだけで、ドラッグ＆ドロップのアップロードは widget 側に残る。
it('drops write actions without file:write', async () => {
  session.permissions = ['task:read', 'file:read'];

  renderWidget();
  await screen.findByTestId('filemanager');

  const handlers = registeredHandlers();
  const file = new File(['x'], 'a.txt');

  expect(handlers.get('create-file')?.({ file: { name: 'a.txt', file }, parent: '/' })).toBe(false);
  expect(filesPost).not.toHaveBeenCalled();
});

it('performs write actions with file:write', async () => {
  session.permissions = ['task:read', 'task:write', 'file:read', 'file:write'];
  filesPost.mockResolvedValue(rpcResponse({}, { ok: false, status: 500 }));

  renderWidget();
  await screen.findByTestId('filemanager');

  const handlers = registeredHandlers();

  expect(handlers.get('create-file')?.({ file: { name: 'folder' }, parent: '/' })).toBe(false);
  expect(filesPost).toHaveBeenCalledWith({
    json: {
      parentId: '00000000-0000-0000-0000-000000000000',
      name: 'folder',
      kind: 'folder',
    },
  });
});
