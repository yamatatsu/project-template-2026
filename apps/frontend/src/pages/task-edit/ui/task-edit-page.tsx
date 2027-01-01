import { useQuery } from '@tanstack/react-query';

import { taskDetailQuery } from '@/entities/task';
import { TaskForm } from '@/features/task-form';
import { ButtonLink } from '@/shared/ui/button-link';
import { LoadError } from '@/shared/ui/load-error';

export function TaskEditPage({ taskId }: { taskId: string }) {
  const { data: task, isPending, isError, refetch } = useQuery(taskDetailQuery(taskId));

  if (isPending) {
    return (
      <p className="text-muted-foreground p-6 text-sm" data-testid="task-edit-loading">
        読み込み中...
      </p>
    );
  }

  if (task === undefined) {
    return (
      <div className="p-6">
        <LoadError message="タスクを取得できませんでした。" onRetry={() => void refetch()}>
          <ButtonLink to="/tasks" variant="outline">
            一覧へ戻る
          </ButtonLink>
        </LoadError>
      </div>
    );
  }

  if (task === null) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <p className="text-destructive text-sm" data-testid="task-edit-error">
          タスクが見つかりませんでした。
        </p>
        <ButtonLink to="/tasks" variant="outline">
          一覧へ戻る
        </ButtonLink>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex items-center gap-3">
        <ButtonLink to="/tasks/$taskId" params={{ taskId: task.id }} variant="ghost" size="sm">
          ← 詳細へ
        </ButtonLink>
        <h1 className="text-2xl font-bold">タスクを編集</h1>
      </div>
      {isError && (
        <p role="alert" className="text-destructive text-sm">
          タスクの最新の内容を取得できませんでした
        </p>
      )}
      <TaskForm mode="edit" task={task} />
    </div>
  );
}
