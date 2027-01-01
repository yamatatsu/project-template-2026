import { useQuery } from '@tanstack/react-query';

import { hasPermission, sessionQuery } from '@/entities/session';
import { formatDateTime } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';

import { taskCommentsQuery } from '../api/task-comments';
import type { TaskComment } from '../model/task-comment';
import { TaskCommentForm } from './task-comment-form';

export function TaskComments({ taskId }: { taskId: string }) {
  const { data: session } = useQuery(sessionQuery());

  return (
    <section aria-label="コメント" className="flex flex-col gap-4">
      <h3 className="text-lg font-bold">コメント</h3>
      <TaskCommentList taskId={taskId} currentUserSub={session?.userSub} />
      {hasPermission(session, 'comment:write') && <TaskCommentForm taskId={taskId} />}
    </section>
  );
}

function TaskCommentList({
  taskId,
  currentUserSub,
}: {
  taskId: string;
  currentUserSub: string | undefined;
}) {
  const { data, isPending, isError } = useQuery(taskCommentsQuery(taskId));

  if (isPending) {
    return <p className="text-muted-foreground text-sm">読み込み中...</p>;
  }

  return (
    <>
      {/* 取り直しに失敗しても、取得済みのコメントは出したままにする。 */}
      {isError && (
        <p role="alert" className="text-destructive text-sm">
          コメントの取得に失敗しました
        </p>
      )}
      {data?.items.length === 0 && (
        <p className="text-muted-foreground text-sm">コメントはまだありません。</p>
      )}
      {data && data.items.length > 0 && (
        <ul aria-label="コメント一覧" className="flex flex-col gap-4">
          {data.items.map((comment) => (
            <li key={comment.id} className="pl-6">
              <TaskCommentItem
                comment={comment}
                isMine={comment.createdByUserSub === currentUserSub}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function TaskCommentItem({ comment, isMine }: { comment: TaskComment; isMine: boolean }) {
  return (
    <article className="flex flex-col gap-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground wrap-anywhere">{comment.createdByUserSub}</span>
        {isMine && <Badge variant="secondary">自分</Badge>}
        <time dateTime={comment.meta.createdAt} className="text-muted-foreground text-xs">
          {formatDateTime(comment.meta.createdAt)}
        </time>
      </div>
      <p className="wrap-anywhere whitespace-pre-wrap">{comment.body}</p>
    </article>
  );
}
