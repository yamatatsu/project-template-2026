import { expect, type Page, test } from '@playwright/test';

import { storageStatePath } from './roles.ts';

test.use({ storageState: storageStatePath('admin') });

test('admin は他のユーザーを昇格・降格できる', async ({ page }) => {
  await changeRole(page, 'member-user', '管理者');
  await expect(page.getByRole('heading', { name: 'ユーザー詳細' })).toBeVisible();
  await expect(page.getByText('管理者', { exact: true })).toBeVisible();

  // 降格の確認を兼ねて、他のテストが前提にする seed のロールに戻す。
  await changeRole(page, 'member-user', 'メンバー');
  await expect(page.getByRole('heading', { name: 'ユーザー詳細' })).toBeVisible();
  await expect(page.getByText('メンバー', { exact: true })).toBeVisible();
});

test('admin は自分自身を降格できない', async ({ page }) => {
  await changeRole(page, 'admin-user', 'メンバー');
  await expect(page.getByRole('alert')).toHaveText(
    '自分自身を管理者から降格することはできません。',
  );

  await page.goto('/users');
  await expect(page.getByRole('row', { name: 'admin-user' })).toContainText('管理者');
});

async function changeRole(page: Page, userSub: string, roleLabel: string): Promise<void> {
  await page.goto('/users');
  await page.getByRole('row', { name: userSub }).getByRole('link', { name: 'ロール変更' }).click();
  await page.getByLabel('ロール').click();
  await page.getByRole('option', { name: roleLabel }).click();
  await page.getByRole('button', { name: '更新' }).click();
}
