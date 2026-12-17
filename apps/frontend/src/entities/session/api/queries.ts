import { queryOptions } from '@tanstack/react-query';

import { client } from '@/shared/api';

import { UnauthorizedError } from '../lib/unauthorized-error';

/** 現在のセッションの query key。 */
export const sessionKeys = {
  current: ['session'] as const,
};

/**
 * 現在のユーザー（API の `GET /api/me`）の query options。
 *
 * 401 だけを `UnauthorizedError` にし、auth guard がログインへリダイレクトできるようにする。
 * それ以外の non-OK（dev proxy の 502 や 5xx）は API に届いていないだけなので、ログインへ
 * 飛ばしても遷移先が同じく失敗する。別のエラーとして auth guard にエラー画面を出させる。
 * どちらもリトライで直る見込みが薄く、全画面を待たせるだけなので `retry: false`。
 */
export function sessionQuery() {
  return queryOptions({
    queryKey: sessionKeys.current,
    queryFn: async () => {
      const res = await client.me.$get();
      if (res.status === 401) {
        throw new UnauthorizedError();
      }
      if (!res.ok) {
        throw new Error(`セッションの取得に失敗しました（HTTP ${res.status}）`);
      }
      return res.json();
    },
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}
