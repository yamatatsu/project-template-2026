import { err, ok, type Result } from '@icasu/simple-result';

// ドメインの語彙（role の集合）の単一定義源。
export const userRoleValues = ['member', 'admin'] as const;
export type UserRole = (typeof userRoleValues)[number];

// 記録メタデータ（版・監査タイムスタンプ）はドメインに持たせない（entities/task.ts と同じ規約）。
export type User = {
  id: string;
  // OIDC の sub。session.userSub と突き合わせるドメイン User の結合キー（identity）。
  userSub: string;
  role: UserRole;
};

export type RoleChangeError = { type: 'self-demotion-forbidden' };

// 生成時の初期 role（昇格は applyRoleChange）。
const DEFAULT_ROLE: UserRole = 'member';

/**
 * identity（userSub）から新規 User を組み立てる純粋関数（副作用なし・DB を触らない）。role は member に
 * 固定し、id は実行時コンテキストとして外から注入する。
 */
export function createUser(identity: { userSub: string }, { id }: { id: string }): User {
  return { id, userSub: identity.userSub, role: DEFAULT_ROLE };
}

/**
 * ロードした User の role を変えた次の状態を返す純粋関数（副作用なし・DB を触らない）。
 * 自分自身の降格は、操作ミスで自分を管理機能から締め出す事故を防ぐために拒否する。admin が 0 人に
 * ならないことまでは保証しない（2 人の admin が同時に互いを降格すると両方通る）。
 */
export function applyRoleChange(
  current: User,
  role: UserRole,
  { actorId }: { actorId: string },
): Result<User, RoleChangeError> {
  if (current.id === actorId && role !== 'admin') {
    return err({ type: 'self-demotion-forbidden' });
  }
  return ok({ ...current, role });
}
