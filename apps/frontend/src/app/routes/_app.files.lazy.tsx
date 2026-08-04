import { createLazyFileRoute } from '@tanstack/react-router';

import { FilesPage } from '@/pages/files';

export const Route = createLazyFileRoute('/_app/files')({
  component: FilesPage,
});
