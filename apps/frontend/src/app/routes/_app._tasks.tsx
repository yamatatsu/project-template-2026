import { createFileRoute, useParams } from '@tanstack/react-router';

import { TasksPage } from '@/pages/tasks';

// 一覧と詳細を並べる画面を、`/tasks` と `/tasks/$taskId` の共通の親が描画する。葉のルートごとに
// 描画すると、タスクを選ぶたびに画面が作り直され、一覧のページ位置とスクロール位置が失われる。
export const Route = createFileRoute('/_app/_tasks')({
  component: RouteComponent,
});

function RouteComponent() {
  // taskId は子ルートの param なので、このルートに紐づく Route.useParams() では取れない。
  const { taskId } = useParams({ strict: false });
  return <TasksPage taskId={taskId} />;
}
