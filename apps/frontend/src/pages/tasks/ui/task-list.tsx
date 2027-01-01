import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { type Task, TaskPriorityBadge, TaskStatusBadge, taskListQuery } from '@/entities/task';
import { formatDateTime } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card';
import { LoadError } from '@/shared/ui/load-error';
import { Pager, type PagerState } from '@/shared/ui/pager';

const DEFAULT_PAGE_SIZE = 20;

export function TaskList() {
  const [pagination, setPagination] = useState<PagerState>({
    pageIndex: 0,
    pageSize: DEFAULT_PAGE_SIZE,
  });
  const { data, isPending, isError, refetch } = useQuery(
    // pagination（0 始まり）をワイヤの page（1 始まり）に読み替える。
    taskListQuery({ page: pagination.pageIndex + 1, pageSize: pagination.pageSize }),
  );

  if (isPending) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="task-list-loading">
        読み込み中...
      </p>
    );
  }

  if (!data) {
    const { pageIndex, pageSize } = pagination;
    return (
      <LoadError
        message="タスク一覧の取得に失敗しました"
        onRetry={() => void refetch()}
        data-testid="task-list-error"
      >
        {/* 件数が分からずページャを出せないので、ここから前のページへ戻れるようにする。 */}
        {pageIndex > 0 && (
          <Button
            variant="outline"
            onClick={() => setPagination({ pageIndex: pageIndex - 1, pageSize })}
          >
            前のページへ戻る
          </Button>
        )}
      </LoadError>
    );
  }

  const reloadError = isError && (
    <p role="alert" className="text-destructive text-sm">
      タスク一覧の最新の内容を取得できませんでした
    </p>
  );

  if (data.total === 0) {
    return (
      <>
        {reloadError}
        <p className="text-muted-foreground text-sm" data-testid="task-list-empty">
          タスクがありません。
        </p>
      </>
    );
  }

  return (
    <>
      {reloadError}
      <ul
        // 取得済みのページへ移ると要素が使い回され、前のページのスクロール位置が残ってしまう。
        key={pagination.pageIndex}
        aria-label="タスク一覧"
        // p-1 はカードの ring がスクロール領域の端で切れるのを防ぐ。
        className="-m-1 flex flex-col gap-3 p-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
      >
        {data.items.map((task) => (
          <li key={task.id}>
            <TaskCard task={task} />
          </li>
        ))}
      </ul>
      <Pager total={data.total} pagination={pagination} onPaginationChange={setPagination} />
    </>
  );
}

function TaskCard({ task }: { task: Task }) {
  return (
    <Card
      size="sm"
      className="hover:bg-muted/50 has-focus-visible:ring-ring has-aria-[current=page]:bg-muted has-aria-[current=page]:ring-primary relative has-focus-visible:ring-2 has-aria-[current=page]:ring-2"
    >
      <CardHeader>
        <CardTitle>
          {/* リンクの名前をタイトルだけに保ったまま、当たり判定をカード全体へ広げる。 */}
          <Link
            to="/tasks/$taskId"
            params={{ taskId: task.id }}
            className="outline-none after:absolute after:inset-0"
          >
            {task.title}
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <TaskStatusBadge status={task.status} />
        <TaskPriorityBadge priority={task.priority} />
        <span className="text-muted-foreground text-xs">期限: {formatDateTime(task.dueDate)}</span>
      </CardContent>
    </Card>
  );
}
