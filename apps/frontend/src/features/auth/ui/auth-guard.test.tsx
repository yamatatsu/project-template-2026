import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { rpcResponse } from '@/__tests__/fixtures';
import { sessionQuery } from '@/entities/session';

import { AuthGuard } from './auth-guard';

const { meGet, redirectToLogin } = vi.hoisted(() => ({
  meGet: vi.fn(),
  redirectToLogin: vi.fn(),
}));

vi.mock('@/shared/api', () => ({ client: { me: { $get: meGet } } }));
vi.mock('../lib/urls', () => ({ redirectToLogin }));

const SESSION = {
  userSub: 'test-user',
  email: 'test@example.com',
  permissions: [],
  rootFileNodeId: '00000000-0000-0000-0000-000000000000',
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 実アプリの AppHeader / AppSidebar と同じく、children 側にも session の observer を置く。
// 無限ループはこの observer のマウント時再取得で起きていたので、再現に必要。
function SessionConsumer() {
  const { data } = useQuery(sessionQuery());
  return <p>{data?.email ?? 'no-session'}</p>;
}

function renderGuard() {
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <AuthGuard>
        <SessionConsumer />
      </AuthGuard>
    </QueryClientProvider>,
  );
  return queryClient;
}

describe('AuthGuard', () => {
  it('renders children when the session is available', async () => {
    meGet.mockResolvedValue(rpcResponse(SESSION));
    renderGuard();

    expect(await screen.findByText('test@example.com')).toBeInTheDocument();
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it('redirects to login on 401', async () => {
    meGet.mockResolvedValue(rpcResponse({ error: 'unauthenticated' }, { ok: false, status: 401 }));
    renderGuard();

    await vi.waitFor(() => expect(redirectToLogin).toHaveBeenCalledOnce());
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('shows an error screen instead of children when the API is unreachable', async () => {
    meGet.mockRejectedValue(new TypeError('Failed to fetch'));
    renderGuard();

    expect(await screen.findByRole('alert')).toHaveTextContent('サーバに接続できませんでした');
    expect(screen.queryByText('no-session')).not.toBeInTheDocument();
    expect(redirectToLogin).not.toHaveBeenCalled();
    // children を描画すると observer のマウント時再取得で再試行が続いていた。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(meGet).toHaveBeenCalledOnce();
  });

  it('shows the error screen on a non-401 failure such as a proxy 502', async () => {
    meGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 502 }));
    renderGuard();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it('keeps children mounted when a refetch fails after the session was loaded', async () => {
    meGet.mockResolvedValueOnce(rpcResponse(SESSION));
    meGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 502 }));
    const queryClient = renderGuard();
    const child = await screen.findByText('test@example.com');

    await queryClient.refetchQueries(sessionQuery());

    expect(queryClient.getQueryState(sessionQuery().queryKey)?.status).toBe('error');
    // 外れる場合は、失敗が画面に伝わった後に外れる。すぐに確かめると見逃す。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(child).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it('redirects to login when a refetch returns 401 after the session was loaded', async () => {
    meGet.mockResolvedValueOnce(rpcResponse(SESSION));
    meGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 401 }));
    const queryClient = renderGuard();
    await screen.findByText('test@example.com');

    await queryClient.refetchQueries(sessionQuery());

    await vi.waitFor(() => expect(redirectToLogin).toHaveBeenCalledOnce());
    expect(screen.queryByText('test@example.com')).not.toBeInTheDocument();
  });

  it('renders children after a successful retry', async () => {
    meGet.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    meGet.mockResolvedValue(rpcResponse(SESSION));
    renderGuard();

    await userEvent.click(await screen.findByRole('button', { name: '再試行' }));

    expect(await screen.findByText('test@example.com')).toBeInTheDocument();
  });
});
