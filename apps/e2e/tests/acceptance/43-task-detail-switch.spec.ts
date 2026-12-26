import { expect, test } from '@playwright/test';

import { storageStatePath } from '../roles.ts';

test.use({ storageState: storageStatePath('admin') });

test('AC1: 削除の応答を待つ間に別のタスクを開いたら、削除が終わってもそのタスクが表示されたまま', async ({
  page,
}) => {
  const list = page.getByRole('list', { name: 'タスク一覧' });
  const detail = page.getByRole('region', { name: 'タスク詳細' });
  const title = '受け入れテスト 43 で削除するタスク';

  await page.goto('/tasks/new');
  await page.getByLabel('タイトル').fill(title);
  await page.getByRole('button', { name: '作成' }).click();
  await expect(detail.getByText(title)).toBeVisible();

  // 応答を待つ間に操作できるように、削除の要求を止めておく。
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'DELETE') await released;
    await route.fallback();
  });

  await detail.getByRole('button', { name: '削除' }).click();
  const dialog = page.getByRole('dialog', { name: 'タスクを削除しますか？' });
  await dialog.getByRole('button', { name: '削除する' }).click();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await list.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
  await expect(detail.getByText('サンプルタスク #1', { exact: true })).toBeVisible();

  release();
  await expect(list.getByRole('link', { name: title })).toHaveCount(0);
  // 閉じてしまう場合も、一覧から消えた少し後に起きる。すぐに確かめると見逃す。
  await page.waitForTimeout(1000);
  await expect(detail.getByText('サンプルタスク #1', { exact: true })).toBeVisible();
});

test.describe('詳細が収まらない高さの画面', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  test('AC4: 詳細を下まで送ってから別のタスクを選ぶと、先頭から表示される', async ({ page }) => {
    const list = page.getByRole('list', { name: 'タスク一覧' });
    const detail = page.getByRole('region', { name: 'タスク詳細' });
    const heading = detail.getByRole('heading', { name: 'タスク詳細' });
    const open = async (title: string) => {
      await list.getByRole('link', { name: title, exact: true }).click();
      await expect(detail.getByText(title, { exact: true })).toBeVisible();
    };

    await page.goto('/tasks');
    // 一度開いたタスクへ戻るときに起きるので、先に両方を開いておく。
    await open('サンプルタスク #1');
    await open('サンプルタスク #2');

    await detail.getByRole('button', { name: '削除' }).scrollIntoViewIfNeeded();
    await expect(heading).not.toBeInViewport();

    await list.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
    await expect(detail.getByText('サンプルタスク #1', { exact: true })).toBeAttached();
    await expect(heading).toBeInViewport();
  });
});
