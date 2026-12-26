import { useQuery } from '@tanstack/react-query';

import { hasPermission, sessionQuery } from '@/entities/session';
import { cn } from '@/shared/lib/utils';
import { ButtonLink } from '@/shared/ui/button-link';

import { TaskDetail } from './task-detail';
import { TaskList } from './task-list';

/** 左に一覧、右に選択中のタスクの詳細を並べる。狭い画面では、選択の有無に応じてどちらか片方だけを出す。 */
export function TasksPage({ taskId }: { taskId?: string }) {
  const { data: session } = useQuery(sessionQuery());
  const canWrite = hasPermission(session, 'task:write');
  const isSelected = taskId !== undefined;

  return (
    // 中身を absolute にして画面の高さに収める。通常の配置だと中身の分だけページが伸び、
    // ペインごとにスクロールできない。
    <div className="lg:relative lg:min-h-0 lg:flex-1">
      <div className="lg:absolute lg:inset-0 lg:flex">
        <div
          className={cn(
            'flex-col gap-4 p-6 lg:flex lg:w-96 lg:shrink-0 lg:border-r lg:p-4',
            isSelected ? 'hidden' : 'flex',
          )}
        >
          <div className="flex items-center justify-between">
            <h1 className="text-2xl font-bold">タスク</h1>
            {canWrite && <ButtonLink to="/tasks/new">新規作成</ButtonLink>}
          </div>
          <TaskList />
        </div>

        <div
          // 取得済みのタスクへ移ると要素が使い回され、前のタスクのスクロール位置や削除のエラーが残ってしまう。
          key={taskId}
          className={cn(
            'p-6 lg:block lg:p-4 lg:min-w-0 lg:flex-1 lg:overflow-y-auto',
            !isSelected && 'hidden',
          )}
        >
          {isSelected ? (
            <TaskDetail taskId={taskId} canWrite={canWrite} />
          ) : (
            <p className="text-muted-foreground text-sm">タスクを選択してください。</p>
          )}
        </div>
      </div>
    </div>
  );
}
