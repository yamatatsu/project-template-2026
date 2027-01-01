import { db } from '@icasu/db/client';
import { usersTable } from '@icasu/db/schema';
import { and, eq } from 'drizzle-orm';

import type { User } from '../entities/user.ts';
import {
  INITIAL_VERSION,
  incrementVersion,
  nullOnDataConflict,
  type Persisted,
  retryOnTransientAbort,
  toPersisted,
} from './shared/index.ts';

export async function findUser(id: string): Promise<Persisted<User> | null> {
  const [row] = await retryOnTransientAbort(() =>
    db.select().from(usersTable).where(eq(usersTable.id, id)),
  );
  return row ? toPersisted(row) : null;
}

// session から User を解決する経路は記録メタデータを読まない（/me も監査も id/role まで）ので、
// 封筒を剥がしてドメイン値だけ返す。
export async function findUserBySub(userSub: string): Promise<User | null> {
  const [row] = await retryOnTransientAbort(() =>
    db.select().from(usersTable).where(eq(usersTable.userSub, userSub)),
  );
  return row ? toPersisted(row).value : null;
}

/**
 * 新規 User を追加する。並行初回アクセスで重複しうるので `unique(user_sub)` + `onConflictDoNothing` で
 * 吸収する。競合時は「勝った行」を返せないため void とし、正準な行は呼び出し側が読み直して収束させる。
 * 記録メタデータ（版の起点・タイムスタンプ）はここで打つ。
 */
export async function addUser(user: User): Promise<void> {
  const now = new Date();
  await retryOnTransientAbort(() =>
    db
      .insert(usersTable)
      .values({
        ...user,
        version: INITIAL_VERSION,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing(),
  );
}

/**
 * 次の状態を永続化する。楽観ロックは saveTask と同じく `WHERE version = expectedVersion` の CAS で掛け、
 * 負けたら null を返す（DSQL が競合で中断したときも同じ）。
 */
export async function saveUser(
  user: User,
  expectedVersion: number,
): Promise<Persisted<User> | null> {
  // userSub（IdP との結合キー）は不変なので書き戻さない（万一上流で書き換わっていても永続化させない）。
  const { id, userSub: _userSub, ...fields } = user;
  const now = new Date();
  const rows = await nullOnDataConflict(() =>
    db
      .update(usersTable)
      .set({ ...fields, updatedAt: now, version: incrementVersion(usersTable) })
      .where(and(eq(usersTable.id, id), eq(usersTable.version, expectedVersion)))
      .returning(),
  );
  const saved = rows?.[0];
  return saved ? toPersisted(saved) : null;
}
