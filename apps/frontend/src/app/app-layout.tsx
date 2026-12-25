import { Outlet } from '@tanstack/react-router';

import { AuthGuard } from '@/features/auth';

import { QueryProvider } from './providers/query-provider';

// アプリ全体の最小シェル: providers と認証ゲートだけを供給し、ヘッダー/サイドナビは
// pathless レイアウト（routes/_app.tsx）に委ねる。
export function AppLayout() {
  return (
    <QueryProvider>
      <AuthGuard>
        <Outlet />
      </AuthGuard>
    </QueryProvider>
  );
}
