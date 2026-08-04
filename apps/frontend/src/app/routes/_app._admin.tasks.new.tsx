import { createFileRoute } from '@tanstack/react-router';

import { TaskNewPage } from '@/pages/task-new';

export const Route = createFileRoute('/_app/_admin/tasks/new')({
  component: TaskNewPage,
});
