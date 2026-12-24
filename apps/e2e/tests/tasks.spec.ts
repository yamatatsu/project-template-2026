import { expect, test } from '@playwright/test';

import { storageStatePath } from './roles.ts';

test.use({ storageState: storageStatePath('admin') });

test('admin はタスクを作成・編集・削除できる', async ({ page }) => {
  await page.goto('/tasks');
  await page.getByRole('link', { name: '新規作成' }).click();

  await page.getByLabel('タイトル').fill('E2E で作成したタスク');
  await page.getByLabel('説明').fill('E2E から入力した説明');
  await page.getByRole('button', { name: '作成' }).click();

  await expect(page.getByRole('heading', { name: 'タスク詳細' })).toBeVisible();
  await expect(page.getByText('E2E で作成したタスク')).toBeVisible();
  // ci-gate の確認用にわざと失敗させる。マージしない。
  await expect(page.getByText('存在しない説明')).toBeVisible();

  await page.getByRole('link', { name: '編集' }).click();
  await expect(page.getByRole('heading', { name: 'タスクを編集' })).toBeVisible();
  await page.getByLabel('タイトル').fill('E2E で編集したタスク');
  await page.getByRole('button', { name: '更新' }).click();

  await expect(page.getByRole('heading', { name: 'タスク詳細' })).toBeVisible();
  await expect(page.getByText('E2E で編集したタスク')).toBeVisible();

  await page.getByRole('button', { name: '削除' }).click();
  const dialog = page.getByRole('dialog', { name: 'タスクを削除しますか？' });
  await dialog.getByRole('button', { name: '削除する' }).click();

  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole('link', { name: 'E2E で編集したタスク' })).toHaveCount(0);
});
