import { expect, test } from '@playwright/test';

import { storageStatePath } from './roles.ts';

test.describe('member', () => {
  test.use({ storageState: storageStatePath('member') });

  test('管理用のメニューが出ず、管理画面の URL を開いてもタスク一覧に戻される', async ({
    page,
  }) => {
    await page.goto('/');
    const nav = page.getByRole('list').first();
    await expect(nav.getByRole('link', { name: 'タスク', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ファイル' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ユーザー' })).toHaveCount(0);

    await page.goto('/tasks/new');
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole('heading', { name: 'タスク', exact: true })).toBeVisible();

    await page.goto('/users');
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole('heading', { name: 'タスク', exact: true })).toBeVisible();
  });

  test('タスクは一覧も詳細も閲覧だけできる', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/tasks$/);
    const taskLink = page.getByRole('link', { name: 'サンプルタスク #1', exact: true });
    await expect(taskLink).toBeVisible();
    await expect(page.getByRole('link', { name: '新規作成' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '編集' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '削除' })).toHaveCount(0);

    await taskLink.click();
    await expect(page.getByRole('heading', { name: 'タスク詳細' })).toBeVisible();
    await expect(page.getByRole('link', { name: '編集' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '削除' })).toHaveCount(0);
  });
});

test.describe('admin', () => {
  test.use({ storageState: storageStatePath('admin') });

  test('管理用のメニューが出る', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('list').first();
    await expect(nav.getByRole('link', { name: 'ユーザー' })).toBeVisible();
  });
});
