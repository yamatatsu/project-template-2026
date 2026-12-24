import type { InferResponseType } from 'hono/client';

import type { client } from '@/shared/api';

/**
 * Hono RPC のレスポンス（一覧エンドポイントの 200 の `items` 要素）から導出した User エンティティ型。
 *
 * email は持たない（IdP が真実源で、API も返さない）ので、画面での識別には `userSub` を使う。
 */
export type User = InferResponseType<typeof client.users.$get, 200>['items'][number];

export type UserRole = User['role'];

export const userRoleLabels: Record<UserRole, string> = {
  member: 'メンバー',
  admin: '管理者',
};

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

export const userRoleVariants: Record<UserRole, BadgeVariant> = {
  member: 'outline',
  admin: 'default',
};

export const userRoleOptions: UserRole[] = ['member', 'admin'];
