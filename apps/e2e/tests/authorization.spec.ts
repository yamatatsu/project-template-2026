import { expect, test } from '@playwright/test';

import { storageStatePath } from './roles.ts';

test.describe('member', () => {
  test.use({ storageState: storageStatePath('member') });

  test('管理用のメニューが出ず、管理画面の URL を開いてもトップに戻される', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('list').first();
    await expect(nav.getByRole('link', { name: 'タスク', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ファイル' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'タスク管理' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'ユーザー' })).toHaveCount(0);

    await page.goto('/tasks/new');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'タスク一覧' })).toBeVisible();

    await page.goto('/users');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'タスク一覧' })).toBeVisible();
  });
});

test.describe('admin', () => {
  test.use({ storageState: storageStatePath('admin') });

  test('管理用のメニューが出る', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('list').first();
    await expect(nav.getByRole('link', { name: 'タスク管理' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ユーザー' })).toBeVisible();
  });
});
