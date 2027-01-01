import { type Browser, expect, type Page, test as base } from '@playwright/test';

import { storageStatePath } from '../roles.ts';
import { deleteTasksByTitle } from '../task-cleanup.ts';

/** taskUrl のタスクに付けうるタイトル。このタイトルのタスクは、テストが途中で落ちても消す。 */
const TITLES = {
  original: '元のタイトル',
  first: '先に更新したタイトル',
  late: '後から送るタイトル',
};

/**
 * creatorPage: タスクを作るページ。作ったタスクは、作成の途中で落ちても消す。
 * taskUrl: このテストだけが使うタスクの詳細の URL。
 * memberEditUrl: member-user のロール変更の URL。終わったら seed のロール（メンバー）に戻す。
 */
const test = base.extend<{ creatorPage: Page; taskUrl: string; memberEditUrl: string }>({
  // 準備の途中で時間切れになった fixture は後始末が動かないので、後始末を taskUrl と分けている。
  creatorPage: async ({ browser }, use) => {
    const page = await openPageAsOther(browser);
    await use(page);
    await deleteTasksByTitle(page.request, Object.values(TITLES));
    await page.context().close();
  },
  taskUrl: async ({ creatorPage: page }, use) => {
    await page.goto('/tasks/new');
    await page.getByLabel('タイトル').fill(TITLES.original);
    // 応答の前に落ちると、後片付けが一覧を調べた後にタスクができて残ることがある。
    const created = page.waitForResponse((response) => response.request().method() === 'POST');
    await page.getByRole('button', { name: '作成' }).click();
    await created;
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    await use(page.url());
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
  await expect(page.getByLabel('タイトル')).toHaveValue(TITLES.original);
  await page.getByLabel('タイトル').fill(TITLES.late);

  const other = await openPageAsOther(browser);
  await other.goto(`${taskUrl}/edit`);
  await other.getByLabel('タイトル').fill(TITLES.first);
  await other.getByRole('button', { name: '更新' }).click();
  await expect(other).toHaveURL(taskUrl);
  await other.context().close();

  await returnToTab(page, '**/api/tasks/*');
  await page.getByRole('button', { name: '更新' }).click();

  await expect(page.getByText(CONFLICT)).toBeVisible();
  await page.goto(`${taskUrl}/edit`);
  await expect(page.getByLabel('タイトル')).toHaveValue(TITLES.first);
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
