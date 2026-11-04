import { DropdownMenuItem } from '@/shared/ui/dropdown-menu';

import { authUrls } from '../lib/urls';

/**
 * ログアウトのメニュー項目 — API へのフルページ遷移で、API がセッションを破棄した上で
 * プロバイダのログアウトエンドポイントへリダイレクトする。`DropdownMenuContent` の
 * 中に置いて使う。
 */
export function LogoutButton() {
  return (
    <DropdownMenuItem
      onClick={() => {
        window.location.href = authUrls.logout();
      }}
    >
      ログアウト
    </DropdownMenuItem>
  );
}
