import { createFileRoute, Outlet } from '@tanstack/react-router';

import { AdminGuard } from '@/features/auth';

// admin 限定の画面群を閉じるゲートだけのレイアウト。見た目は外側の _app シェルが持つので、ここは
// AdminGuard 以外を持たない。member も入れる画面（/tasks や /files）は _app 直下に置く。
export const Route = createFileRoute('/_app/_admin')({
  component: AdminLayout,
});

function AdminLayout() {
  return (
    <AdminGuard>
      <Outlet />
    </AdminGuard>
  );
}
