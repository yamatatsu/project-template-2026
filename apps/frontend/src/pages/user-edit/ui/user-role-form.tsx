import { useForm } from '@tanstack/react-form';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { InferRequestType } from 'hono/client';

import {
  type User,
  type UserRole,
  userKeys,
  userRoleLabels,
  userRoleOptions,
} from '@/entities/user';
import { client } from '@/shared/api';
import { Button } from '@/shared/ui/button';
import { Label } from '@/shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select';

type UpdateUserInput = InferRequestType<(typeof client.users)[':id']['$put']>['json'];

export function UserRoleForm({ user }: { user: User }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const updateMutation = useMutation({
    mutationFn: async (json: UpdateUserInput) => {
      const res = await client.users[':id'].$put({ param: { id: user.id }, json });
      if (res.status === 409) {
        throw new Error('他の変更と競合しました。最新の状態を読み込み直してください。');
      }
      if (res.status === 403) {
        // 403 には権限不足（reason なし。認可ミドルウェアが返し、RPC の型には現れない）もあるので、
        // reason で見分ける。
        const body = await res.json();
        throw new Error(
          'reason' in body && body.reason === 'self-demotion-forbidden'
            ? '自分自身を管理者から降格することはできません。'
            : 'ロールを変更する権限がありません。',
        );
      }
      if (!res.ok) throw new Error('ロールの変更に失敗しました');
      return res.json();
    },
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: userKeys.all });
      await navigate({ to: '/users/$userId', params: { userId: updated.id } });
    },
  });

  const form = useForm({
    // 楽観ロックの版もフォームの値に含める。再取得で props が新しくなったとき、TanStack Form は未操作なら値を
    // すべて入れ替え、操作した後ならすべて残すので、選択の土台と版がずれない。送信時に props から版を取ると、
    // 古い選択に新しい版が付き、他の人の変更を競合なしに上書きしてしまう。
    defaultValues: { role: user.role, expectedVersion: user.meta.version },
    onSubmit: ({ value }) => updateMutation.mutate(value),
  });

  return (
    <form
      data-testid="user-role-form"
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <p className="text-sm">
        <span className="text-muted-foreground">ユーザー: </span>
        {user.userSub}
      </p>

      <form.Field name="role">
        {(field) => (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={field.name}>ロール</Label>
            <Select
              // 渡さないと Base UI は選択値を生の値（admin 等）で表示する。
              items={userRoleLabels}
              value={field.state.value}
              // Base UI の Select は選択解除で null を渡してくるが、ロールは必須なので無視する。
              onValueChange={(value: UserRole | null) => {
                if (value !== null) field.handleChange(value);
              }}
            >
              <SelectTrigger id={field.name} className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {userRoleOptions.map((value) => (
                  <SelectItem key={value} value={value}>
                    {userRoleLabels[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </form.Field>

      {updateMutation.isError && (
        <p className="text-destructive text-sm" role="alert">
          {updateMutation.error.message}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={updateMutation.isPending}>
          更新
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={updateMutation.isPending}
          onClick={() => void navigate({ to: '/users/$userId', params: { userId: user.id } })}
        >
          キャンセル
        </Button>
      </div>
    </form>
  );
}
