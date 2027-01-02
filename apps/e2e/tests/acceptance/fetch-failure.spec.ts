import { expect, type Locator, type Page, test } from '@playwright/test';

import { storageStatePath } from '../roles.ts';

test.use({ storageState: storageStatePath('admin') });

// 取得の再試行を待つ間の時間を、早送りできるようにする。
test.beforeEach(({ page }) => page.clock.install());

const MISSING_ID = '11111111-1111-4111-8111-111111111111';

for (const { name, breakRequests } of [
  { name: '5xx', breakRequests: failWithServerError },
  { name: '通信エラー', breakRequests: failWithNetworkError },
]) {
  test(`タスクの編集中に、タスクの再取得が${name}で失敗しても、画面と入力が残る`, async ({
    page,
  }) => {
    await openTaskDetail(page);
    await page.getByRole('link', { name: '編集' }).click();
    await expect(page.getByLabel('タイトル')).toHaveValue('サンプルタスク #1');
    await page.getByLabel('タイトル').fill('書きかけのタイトル');

    await breakRequests(page, '**/api/tasks/*');
    await returnToTab(page);

    await expectEventually(page, page.getByText('タスクの最新の内容を取得できませんでした'));
    await expect(page.getByLabel('タイトル')).toHaveValue('書きかけのタイトル');
  });

  test(`ロールの変更中に、ユーザーの再取得が${name}で失敗しても、画面と入力が残る`, async ({
    page,
  }) => {
    await openUserDetail(page);
    await page.getByRole('link', { name: 'ロール変更' }).click();
    const role = page.getByRole('combobox', { name: 'ロール' });
    await expect(role).toContainText('管理者');
    await role.click();
    await page.getByRole('option', { name: 'メンバー' }).click();

    await breakRequests(page, '**/api/users/*');
    await returnToTab(page);

    await expectEventually(page, page.getByText('ユーザーの最新の内容を取得できませんでした'));
    await expect(role).toContainText('メンバー');
  });
}

for (const { name, path } of [
  { name: 'タスクの詳細', path: `/tasks/${MISSING_ID}` },
  { name: 'タスクの編集', path: `/tasks/${MISSING_ID}/edit` },
]) {
  test(`${name}は、タスクが存在しないことと、取得に失敗したことを区別して表示する`, async ({
    page,
  }) => {
    await page.goto(path);
    await expectEventually(page, page.getByText('タスクが見つかりませんでした。'));
    await expect(page.getByText('タスクを取得できませんでした。')).toHaveCount(0);

    await failWithServerError(page, '**/api/tasks/*');
    await page.reload();
    await expectEventually(page, page.getByText('タスクを取得できませんでした。'));
    await expect(page.getByText('タスクが見つかりませんでした。')).toHaveCount(0);

    await page.unroute('**/api/tasks/*');
    await page.getByRole('button', { name: '再試行' }).click();
    await expectEventually(page, page.getByText('タスクが見つかりませんでした。'));
  });
}

for (const { name, path } of [
  { name: 'ユーザーの詳細', path: `/users/${MISSING_ID}` },
  { name: 'ロールの変更', path: `/users/${MISSING_ID}/edit` },
]) {
  test(`${name}は、ユーザーが存在しないことと、取得に失敗したことを区別して表示する`, async ({
    page,
  }) => {
    await page.goto(path);
    await expectEventually(page, page.getByText('ユーザーが見つかりませんでした。'));
    await expect(page.getByText('ユーザーを取得できませんでした。')).toHaveCount(0);

    await failWithServerError(page, '**/api/users/*');
    await page.reload();
    await expectEventually(page, page.getByText('ユーザーを取得できませんでした。'));
    await expect(page.getByText('ユーザーが見つかりませんでした。')).toHaveCount(0);

    await page.unroute('**/api/users/*');
    await page.getByRole('button', { name: '再試行' }).click();
    await expectEventually(page, page.getByText('ユーザーが見つかりませんでした。'));
  });
}

test('タスク一覧で次のページの取得に失敗しても、再試行できる', async ({ page }) => {
  await failToOpenSecondPage(page);

  await page.unroute('**/api/tasks?*');
  await page.getByRole('button', { name: '再試行' }).click();
  await expect(page.getByText('2 / 6 ページ')).toBeVisible();
});

test('タスク一覧で次のページの取得に失敗しても、前のページに戻れる', async ({ page }) => {
  await failToOpenSecondPage(page);

  await page.getByRole('button', { name: '前のページへ戻る' }).click();
  await expect(page.getByText('1 / 6 ページ')).toBeVisible();
});

async function failToOpenSecondPage(page: Page): Promise<void> {
  await page.goto('/tasks');
  await expect(page.getByText('1 / 6 ページ')).toBeVisible();
  await page.route('**/api/tasks?*', (route) =>
    new URL(route.request().url()).searchParams.get('page') === '2'
      ? route.fulfill({ status: 500 })
      : route.fallback(),
  );
  await page.getByRole('button', { name: '次へ' }).click();
  await expectEventually(page, page.getByText('タスク一覧の取得に失敗しました'));
}

async function openTaskDetail(page: Page): Promise<void> {
  await page.goto('/tasks');
  await page.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
}

async function openUserDetail(page: Page): Promise<void> {
  await page.goto('/users');
  await page.getByRole('link', { name: 'admin-user' }).click();
}

async function failWithServerError(page: Page, url: string): Promise<void> {
  await page.route(url, (route) => route.fulfill({ status: 500 }));
}

async function failWithNetworkError(page: Page, url: string): Promise<void> {
  await page.route(url, (route) => route.abort());
}

/** 別のタブから戻る。表示中のデータが裏で再取得される。 */
async function returnToTab(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
}

/** 再試行が尽きた後の表示を待つ。再試行の間隔は長いので、早送りする。 */
async function expectEventually(page: Page, locator: Locator): Promise<void> {
  await expect(async () => {
    await page.clock.fastForward(5000);
    await expect(locator).toBeVisible({ timeout: 300 });
  }).toPass({ timeout: 15_000 });
}
