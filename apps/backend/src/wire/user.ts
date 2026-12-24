import type { User as UserRow } from '@icasu/db/schema';
import { z } from 'zod';

import { type User, type UserRole, userRoleValues } from '../entities/user.ts';
import type { Persisted } from '../repositories/types.ts';
import { paginationQuerySchema } from './shared/pagination.ts';

// ── リクエスト（入力境界・decode）──────────────────────────────────────────────

// 変更できるのは role だけ。userSub は IdP との結合キーなので入力に含めない。
export const conditionalUserInputSchema = z.object({
  role: z.enum(userRoleValues),
  expectedVersion: z.number().int().positive(),
});

export const userIdParamSchema = z.object({
  id: z.uuid(),
});

export const userListQuerySchema = paginationQuerySchema;

// ── レスポンス（出力境界・encode）──────────────────────────────────────────────

// PUT/GET/list 共通の単一契約。日時が ISO 文字列になる点でドメインの `User` とは別物なので、再 export
// せず境界の独立した契約として宣言する。
export type UserResponse = {
  id: string;
  userSub: string;
  role: UserRole;
  meta: {
    version: number;
    createdAt: string;
    updatedAt: string;
  };
};

export type UserListResponse = {
  items: UserResponse[];
  total: number;
};

/** write 側（PUT）: 永続化済み User をワイヤ形へエンコードする。 */
export function toUserResponse({
  value: user,
  version,
  createdAt,
  updatedAt,
}: Persisted<User>): UserResponse {
  return {
    id: user.id,
    userSub: user.userSub,
    role: user.role,
    meta: {
      version,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    },
  };
}

/**
 * read 側（GET/list）: drizzle 行をワイヤ形へエンコードする。返り値型を `toUserResponse` と共有し、
 * write と形が割れないことを型で保証する。
 */
export function rowToUserResponse(row: UserRow): UserResponse {
  return {
    id: row.id,
    userSub: row.userSub,
    role: row.role,
    meta: {
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
}
