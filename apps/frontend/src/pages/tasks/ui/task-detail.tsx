import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';

import { TaskPriorityBadge, TaskStatusBadge, taskDetailQuery } from '@/entities/task';
import { DeleteTaskButton } from '@/features/delete-task';
import { formatDateTime } from '@/shared/lib/utils';
import { ButtonLink } from '@/shared/ui/button-link';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/shared/ui/card';
import { LoadError } from '@/shared/ui/load-error';

import { TaskComments } from './task-comments';

export function TaskDetail({ taskId, canWrite }: { taskId: string; canWrite: boolean }) {
  const router = useRouter();
  const { data: task, isPending, isError, refetch } = useQuery(taskDetailQuery(taskId));

  // 削除の応答を待つ間に別の画面へ移っていることがある。そのときは、今開いている画面を閉じない。
  const leaveDeletedTask = () => {
    const isStillOpen = router.matchRoute(
      { to: '/tasks/$taskId', params: { taskId } },
      {
        fuzzy: true, // 編集画面も含める
        // 指定しないと、別の画面を読み込んでいる間は移動前の URL と比べ、その移動を取り消してしまう。
        pending: router.state.status === 'pending',
      },
    );
    if (isStillOpen) void router.navigate({ to: '/tasks' });
  };

  if (isPending) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="task-detail-loading">
        読み込み中...
      </p>
    );
  }

  // 取り直しの失敗（isError）では切り替えない。表示中の詳細ごと、書きかけのコメントが消えてしまう。
  if (task === undefined) {
    return (
      <LoadError message="タスクを取得できませんでした。" onRetry={() => void refetch()}>
        <ButtonLink to="/tasks" variant="outline" className="lg:hidden">
          一覧へ戻る
        </ButtonLink>
      </LoadError>
    );
  }

  if (task === null) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="text-destructive text-sm" data-testid="task-detail-error">
          タスクが見つかりませんでした。
        </p>
        <ButtonLink to="/tasks" variant="outline" className="lg:hidden">
          一覧へ戻る
        </ButtonLink>
      </div>
    );
  }

  return (
    <section aria-label="タスク詳細" className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <ButtonLink to="/tasks" variant="ghost" size="sm" className="lg:hidden">
          ← 一覧へ
        </ButtonLink>
        <h2 className="text-2xl font-bold">タスク詳細</h2>
      </div>
      {isError && (
        <p role="alert" className="text-destructive text-sm">
          タスクの最新の内容を取得できませんでした
        </p>
      )}

      <Card data-testid="task-detail">
        <CardHeader>
          <CardTitle>{task.title}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">ステータス:</span>
            <TaskStatusBadge status={task.status} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">優先度:</span>
            <TaskPriorityBadge priority={task.priority} />
          </div>
          <div>
            <span className="text-muted-foreground">期限: </span>
            {formatDateTime(task.dueDate)}
          </div>
          <div>
            <span className="text-muted-foreground">説明: </span>
            <span className="whitespace-pre-wrap">{task.description ?? '-'}</span>
          </div>
          <div>
            <span className="text-muted-foreground">作成日: </span>
            {formatDateTime(task.meta.createdAt)}
          </div>
          <div>
            <span className="text-muted-foreground">更新日: </span>
            {formatDateTime(task.meta.updatedAt)}
          </div>
        </CardContent>
        {canWrite && (
          <CardFooter className="gap-2">
            <ButtonLink to="/tasks/$taskId/edit" params={{ taskId: task.id }}>
              編集
            </ButtonLink>
            <DeleteTaskButton task={task} onDeleted={leaveDeletedTask} />
          </CardFooter>
        )}
      </Card>

      <TaskComments taskId={task.id} />
    </section>
  );
}
