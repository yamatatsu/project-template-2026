import { type APIRequestContext, expect } from '@playwright/test';

/** request は、タスクを消せる admin のもの。 */
export async function deleteTasksByTitle(
  request: APIRequestContext,
  titles: string[],
): Promise<void> {
  // 一覧は作成日時の降順なので、作ったばかりのタスクは必ず先頭のページにある。
  const list = await request.get('/api/tasks');
  await expect(list).toBeOK();
  const { items }: { items: { id: string; title: string }[] } = await list.json();
  const targets = items.filter(({ title }) => titles.includes(title));
  await Promise.all(
    targets.map(async ({ id }) => expect(await request.delete(`/api/tasks/${id}`)).toBeOK()),
  );
}
