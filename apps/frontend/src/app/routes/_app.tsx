import { createFileRoute, Outlet } from '@tanstack/react-router';

import { SidebarInset, SidebarProvider } from '@/shared/ui/sidebar';
import { AppHeader } from '@/widgets/app-header';
import { AppSidebar } from '@/widgets/app-sidebar';

// 全認証ユーザー共通のレイアウトシェル（サイドナビ + ヘッダー）。pathless レイアウトなので URL には
// `_app` が出ない。認証はルートルートの AuthGuard が済ませているので、ここに role のゲートは置かない
// —— admin と member の機能差はサイドメニューの項目の有無と、内側の _app._admin だけに現れる。
export const Route = createFileRoute('/_app')({
  component: AppShell,
});

function AppShell() {
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <AppHeader />
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
}
