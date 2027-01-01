import { expect, type Page, test } from '@playwright/test';

import { storageStatePath } from '../roles.ts';

test.use({ storageState: storageStatePath('admin') });

test('タスクの編集中にログイン状態の再取得が失敗しても、画面と入力が残る', async ({ page }) => {
  await page.clock.install();
  await openTaskEdit(page);
  await page.getByLabel('タイトル').fill('書きかけのタイトル');

  await respondToSession(page, 500);
  await returnToTabLater(page);

  await expect(page.getByLabel('タイトル')).toHaveValue('書きかけのタイトル');
});

test('ロールの変更中にログイン状態の再取得が失敗しても、画面と入力が残る', async ({ page }) => {
  await page.clock.install();
  await page.goto('/users');
  await page
    .getByRole('row', { name: 'admin-user' })
    .getByRole('link', { name: 'ロール変更' })
    .click();
  const role = page.getByRole('combobox', { name: 'ロール' });
  await expect(role).toContainText('管理者');
  await role.click();
  await page.getByRole('option', { name: 'メンバー' }).click();

  await respondToSession(page, 500);
  await returnToTabLater(page);

  await expect(role).toContainText('メンバー');
});

test('ログイン状態の再取得が 401 なら、ログインへ移る', async ({ page }) => {
  await page.clock.install();
  await openTaskEdit(page);

  await respondToSession(page, 401);
  const login = page.waitForRequest((request) => request.url().includes('/auth/login'));
  await returnToTabLater(page);

  await login;
});

test('最初のログイン状態の取得に失敗したときは、エラー画面から再試行できる', async ({ page }) => {
  await respondToSession(page, 500);
  await page.goto('/tasks');
  await expect(page.getByText('サーバに接続できませんでした。')).toBeVisible();

  await page.unroute('**/api/me');
  await page.getByRole('button', { name: '再試行' }).click();
  await expect(page.getByRole('heading', { name: 'タスク', exact: true })).toBeVisible();
});

async function openTaskEdit(page: Page): Promise<void> {
  await page.goto('/tasks');
  await page.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
  await page.getByRole('link', { name: '編集' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('サンプルタスク #1');
}

async function respondToSession(page: Page, status: number): Promise<void> {
  await page.route('**/api/me', (route) => route.fulfill({ status, json: {} }));
}

/** しばらく別のタブを見てから戻る。ログイン状態は、取得から 5 分を過ぎた後に戻ると再取得される。 */
async function returnToTabLater(page: Page): Promise<void> {
  const response = page.waitForResponse('**/api/me');
  await page.clock.fastForward('10:00');
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await response;
  // 画面が消える場合は、応答の少し後に消える。すぐに確かめると見逃す。
  await page.clock.runFor(1000);
}
