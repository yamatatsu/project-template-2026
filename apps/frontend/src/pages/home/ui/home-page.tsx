import { TasksOverview } from './tasks-overview';

// トップページ = 読み取り専用のタスク一覧。member にとっての実質のホーム。
// レイアウトシェル（サイドナビ・ヘッダー）は app 層が全画面共通で供給する。
export function HomePage() {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6">
      <h1 className="mb-4 text-2xl font-bold">タスク一覧</h1>
      <TasksOverview />
    </main>
  );
}
