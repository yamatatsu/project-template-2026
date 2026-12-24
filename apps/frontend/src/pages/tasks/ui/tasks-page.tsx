import { useQuery } from '@tanstack/react-query';

import { hasPermission, sessionQuery } from '@/entities/session';
import { ButtonLink } from '@/shared/ui/button-link';
import { TasksTable } from '@/widgets/tasks-table';

export function TasksPage() {
  const { data: session } = useQuery(sessionQuery());
  const canWrite = hasPermission(session, 'task:write');

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">タスク</h1>
        {canWrite && <ButtonLink to="/tasks/new">新規作成</ButtonLink>}
      </div>
      <TasksTable readonly={!canWrite} />
    </div>
  );
}
