import { useQuery } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';

import { sessionQuery, UnauthorizedError } from '@/entities/session';
import { Button } from '@/shared/ui/button';

import { redirectToLogin } from '../lib/urls';

/**
 * 認証済みセッションの有無でアプリ全体をゲートする。
 *
 * `/api/me` の応答が返るまで（ローディング中）と、未認証でログインへリダイレクト
 * している間は、アプリを描画せず全画面ローディングだけを見せる。未認証ユーザーに
 * 画面が一瞬でも見えてしまうのを防ぐため。応答が返って認証済みなら children を描画し、
 * `UnauthorizedError` のときだけ API のログインルートへリダイレクトする。
 *
 * セッションを一度も取得できないまま認証以外のエラー（API に届かない・5xx）になったら、children を
 * 描画せず、再試行できるエラー画面を出す。children の中にも `sessionQuery` の observer がいるため、
 * 描画するとマウント時の再取得で session が pending に戻り、ローディング表示 → children 再マウント →
 * 再取得…と無限に回ってしまう。
 *
 * 取得済みなら、再取得に失敗しても children を出し続ける。外すと、入力中のフォームの内容が消える。
 * セッションが本当に切れていれば、API に届くようになった後の再取得が 401 になり、ログインへ移る。
 */
export function AuthGuard({ children }: { children: ReactNode }) {
  const { data: session, isPending, error, refetch } = useQuery(sessionQuery());

  const isUnauthorized = error instanceof UnauthorizedError;

  useEffect(() => {
    if (isUnauthorized) {
      redirectToLogin();
    }
  }, [isUnauthorized]);

  if (isPending || isUnauthorized) {
    return <AuthLoadingScreen />;
  }

  if (!session) {
    return <AuthErrorScreen onRetry={() => void refetch()} />;
  }

  return <>{children}</>;
}

/** セッション確認中に見せる全画面ローディング（白背景・中央にスピナー）。 */
function AuthLoadingScreen() {
  return (
    <div
      role="status"
      aria-label="読み込み中"
      className="fixed inset-0 flex items-center justify-center bg-white"
    >
      <Loader2Icon className="size-12 animate-spin text-gray-400" />
    </div>
  );
}

/** セッションを確認できなかったときの全画面エラー。 */
function AuthErrorScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-white"
    >
      <p className="text-sm text-gray-600">サーバに接続できませんでした。</p>
      <Button variant="outline" onClick={onRetry}>
        再試行
      </Button>
    </div>
  );
}
