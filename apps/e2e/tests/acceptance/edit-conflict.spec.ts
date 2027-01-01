import { type Browser, expect, type Page, test as base } from '@playwright/test';

import { storageStatePath } from '../roles.ts';

/**
 * taskUrl: このテストだけが使うタスクの詳細の URL。終わったら消す。
 * memberEditUrl: member-user のロール変更の URL。終わったら seed のロール（メンバー）に戻す。
 */
const test = base.extend<{ taskUrl: string; memberEditUrl: string }>({
  taskUrl: async ({ browser }, use) => {
    const page = await openPageAsOther(browser);
    await page.goto('/tasks/new');
    await page.getByLabel('タイトル').fill('元のタイトル');
    await page.getByRole('button', { name: '作成' }).click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    const url = page.url();
    await use(url);
    await page.goto(url);
    await page.getByRole('button', { name: '削除' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '削除する' }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await page.context().close();
  },
  memberEditUrl: async ({ browser }, use) => {
    const page = await openPageAsOther(browser);
    await page.goto('/users');
    await page
      .getByRole('row', { name: 'member-user' })
      .getByRole('link', { name: 'ロール変更' })
      .click();
    await expect(page.getByRole('combobox', { name: 'ロール' })).toContainText('メンバー');
    const url = page.url();
    await use(url);
    await changeRole(page, url, 'メンバー');
    await page.context().close();
  },
});

test.use({ storageState: storageStatePath('admin') });

const CONFLICT = '他の変更と競合しました。最新の状態を読み込み直してください。';

test('タスクの編集中に他の人が同じタスクを更新すると、再取得の後に「更新」を押しても競合と表示され、先の更新が残る', async ({
  page,
  browser,
  taskUrl,
}) => {
  await page.goto(`${taskUrl}/edit`);
  await expect(page.getByLabel('タイトル')).toHaveValue('元のタイトル');
  await page.getByLabel('タイトル').fill('後から送るタイトル');

  const other = await openPageAsOther(browser);
  await other.goto(`${taskUrl}/edit`);
  await other.getByLabel('タイトル').fill('先に更新したタイトル');
  await other.getByRole('button', { name: '更新' }).click();
  await expect(other).toHaveURL(taskUrl);
  await other.context().close();

  await returnToTab(page, '**/api/tasks/*');
  await page.getByRole('button', { name: '更新' }).click();

  await expect(page.getByText(CONFLICT)).toBeVisible();
  await page.goto(`${taskUrl}/edit`);
  await expect(page.getByLabel('タイトル')).toHaveValue('先に更新したタイトル');
});

test('ロールの変更中に他の人が同じユーザーのロールを変えると、再取得の後に「更新」を押しても競合と表示され、先の変更が残る', async ({
  page,
  browser,
  memberEditUrl,
}) => {
  const role = page.getByRole('combobox', { name: 'ロール' });
  await page.goto(memberEditUrl);
  await expect(role).toContainText('メンバー');
  // 選び直して元に戻す。画面の上では何も変わっていないが、送れば先の変更を取り消してしまう。
  await selectRole(page, '管理者');
  await selectRole(page, 'メンバー');

  const other = await openPageAsOther(browser);
  await changeRole(other, memberEditUrl, '管理者');
  await other.context().close();

  await returnToTab(page, '**/api/users/*');
  await page.getByRole('button', { name: '更新' }).click();

  await expect(page.getByText(CONFLICT)).toBeVisible();
  await page.goto(memberEditUrl);
  await expect(role).toContainText('管理者');
});

async function openPageAsOther(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: storageStatePath('admin') });
  return context.newPage();
}

async function changeRole(page: Page, editUrl: string, roleLabel: string): Promise<void> {
  await page.goto(editUrl);
  await selectRole(page, roleLabel);
  await page.getByRole('button', { name: '更新' }).click();
  await expect(page.getByRole('heading', { name: 'ユーザー詳細' })).toBeVisible();
}

async function selectRole(page: Page, roleLabel: string): Promise<void> {
  const role = page.getByRole('combobox', { name: 'ロール' });
  await role.click();
  await page.getByRole('option', { name: roleLabel }).click();
  await expect(role).toContainText(roleLabel);
}

/** 別のタブから戻り、表示中のデータの再取得が終わるまで待つ。 */
async function returnToTab(page: Page, url: string): Promise<void> {
  const response = page.waitForResponse(url);
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await (await response).finished();
}
