import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { CheckSquare, Folder, SquarePen, Users } from 'lucide-react';

import { hasPermission, sessionQuery } from '@/entities/session';
import { useIsAdmin } from '@/features/auth';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/shared/ui/sidebar';

// admin と member の機能差は、画面の作り分けではなくこのメニューの項目の有無で表す。各項目は
// 「表示に要る条件」を宣言し、セッションが持つ permission で絞る。
//
// `'admin'` は features/auth の admin 判定に委ねる（判定の単一定義をそこに保つ）。それ以外は
// サーバ由来の permission をそのまま見るので、role への権限付与を変えれば UI が追随する。
const navItems = [
  { title: 'タスク', to: '/', icon: CheckSquare, requires: null },
  { title: 'タスク管理', to: '/tasks', icon: SquarePen, requires: 'admin' },
  { title: 'ファイル', to: '/files', icon: Folder, requires: 'file:read' },
  { title: 'ユーザー', to: '/users', icon: Users, requires: 'admin' },
] as const;

export function AppSidebar() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { data: session } = useQuery(sessionQuery());
  const isAdmin = useIsAdmin();

  // 判定が確定するまで（session ロード中）は条件付きの項目を出さない。到達できない画面への
  // 導線を一瞬でも見せないため。
  const visibleItems = navItems.filter((item) => {
    if (item.requires === null) return true;
    if (item.requires === 'admin') return isAdmin === true;
    return hasPermission(session, item.requires);
  });

  return (
    <Sidebar>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleItems.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton
                    isActive={pathname === item.to}
                    render={
                      <Link to={item.to}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    }
                  />
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
