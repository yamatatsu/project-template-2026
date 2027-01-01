import { type APIRequestContext, expect, test as base } from '@playwright/test';

import { storageStatePath } from './roles.ts';

/** titles: 作成・編集するタスクに付けるタイトル。このタイトルのタスクは、テストが途中で落ちても消す。 */
const test = base.extend<{ titles: { created: string; edited: string } }>({
  titles: async ({ request }, use) => {
    const titles = { created: 'E2E で作成したタスク', edited: 'E2E で編集したタスク' };
    await use(titles);
    // 残すと、再試行で通っても、後に流れるタスク一覧のスクリーンショットに写ってしまう。
    await deleteTasksByTitle(request, Object.values(titles));
  },
});

test.use({ storageState: storageStatePath('admin') });

test('admin はタスクを作成・編集・削除できる', async ({ page, titles }) => {
  // 同じタイトルが一覧のカードにも出るので、詳細の中に絞って確かめる。
  const detail = page.getByRole('region', { name: 'タスク詳細' });

  await page.goto('/tasks');
  await page.getByRole('link', { name: '新規作成' }).click();

  await page.getByLabel('タイトル').fill(titles.created);
  await page.getByLabel('説明').fill('E2E から入力した説明');
  await page.getByRole('button', { name: '作成' }).click();

  await expect(detail.getByText(titles.created)).toBeVisible();
  await expect(detail.getByText('E2E から入力した説明')).toBeVisible();

  await page.getByRole('link', { name: '編集' }).click();
  await expect(page.getByRole('heading', { name: 'タスクを編集' })).toBeVisible();
  await page.getByLabel('タイトル').fill(titles.edited);
  await page.getByRole('button', { name: '更新' }).click();

  await expect(detail.getByText(titles.edited)).toBeVisible();

  await page.getByRole('button', { name: '削除' }).click();
  const dialog = page.getByRole('dialog', { name: 'タスクを削除しますか？' });
  await dialog.getByRole('button', { name: '削除する' }).click();

  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole('link', { name: titles.edited })).toHaveCount(0);
});

test('一覧を残したまま、選んだタスクの詳細を切り替えられる', async ({ page }) => {
  const list = page.getByRole('list', { name: 'タスク一覧' });
  const detail = page.getByRole('region', { name: 'タスク詳細' });

  await page.goto('/tasks');
  await expect(page.getByText('タスクを選択してください。')).toBeVisible();

  await list.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
  await expect(detail.getByText('サンプルタスク #1', { exact: true })).toBeVisible();

  await list.getByRole('link', { name: 'サンプルタスク #2', exact: true }).click();
  await expect(detail.getByText('サンプルタスク #2', { exact: true })).toBeVisible();

  await page.goBack();
  await expect(detail.getByText('サンプルタスク #1', { exact: true })).toBeVisible();
});

test.describe('狭い画面', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('一覧と詳細を片方ずつ表示し、行き来できる', async ({ page }) => {
    const list = page.getByRole('list', { name: 'タスク一覧' });
    const detail = page.getByRole('region', { name: 'タスク詳細' });

    await page.goto('/tasks');
    // 一覧を下まで送った状態から開いても、詳細が先頭から見えることも確かめる。
    await list.getByRole('link').last().click();
    await expect(detail.getByRole('heading', { name: 'タスク詳細' })).toBeInViewport();
    await expect(list).toBeHidden();

    await page.getByRole('link', { name: '← 一覧へ' }).click();
    await expect(list).toBeVisible();
    await expect(detail).toBeHidden();
  });
});

async function deleteTasksByTitle(request: APIRequestContext, titles: string[]): Promise<void> {
  // 一覧は作成日時の降順なので、作ったばかりのタスクは必ず先頭のページにある。
  const list = await request.get('/api/tasks');
  await expect(list).toBeOK();
  const { items }: { items: { id: string; title: string }[] } = await list.json();
  const targets = items.filter(({ title }) => titles.includes(title));
  await Promise.all(
    targets.map(async ({ id }) => expect(await request.delete(`/api/tasks/${id}`)).toBeOK()),
  );
}
