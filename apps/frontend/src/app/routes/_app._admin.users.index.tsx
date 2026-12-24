import { createFileRoute } from '@tanstack/react-router';

import { UsersPage } from '@/pages/users';

export const Route = createFileRoute('/_app/_admin/users/')({
  component: UsersPage,
});
