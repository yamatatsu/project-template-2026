import { createFileRoute, redirect } from '@tanstack/react-router';

// トップは専用の画面を持たず、全ユーザーが見られるタスク一覧へ送る。ログイン後の既定の戻り先と
// AdminGuard の送り返し先が `/` なので、入口の URL としては残す。
export const Route = createFileRoute('/_app/')({
  beforeLoad: () => redirect({ to: '/tasks', replace: true, throw: true }),
});
