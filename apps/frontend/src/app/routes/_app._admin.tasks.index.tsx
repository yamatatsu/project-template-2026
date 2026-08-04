import { createFileRoute } from '@tanstack/react-router';

import { TasksPage } from '@/pages/tasks';

export const Route = createFileRoute('/_app/_admin/tasks/')({
  component: TasksPage,
});
