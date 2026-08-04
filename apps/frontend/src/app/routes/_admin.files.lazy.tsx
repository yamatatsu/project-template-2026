import { createLazyFileRoute } from '@tanstack/react-router';

import { FilesPage } from '@/pages/files';

export const Route = createLazyFileRoute('/_admin/files')({
  component: FilesPage,
});
