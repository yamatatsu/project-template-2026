import { createFileRoute } from '@tanstack/react-router';

// 画面は親の _app._tasks が taskId を読んで描画する。ここは URL だけを宣言する。
export const Route = createFileRoute('/_app/_tasks/tasks/$taskId/')();
