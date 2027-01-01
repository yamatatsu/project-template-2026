import { type Browser, expect, type Page, test as base } from '@playwright/test';

import { type Role, roles, storageStatePath } from '../roles.ts';
import { deleteTasksByTitle } from '../task-cleanup.ts';

const TASK_TITLE = 'コメントを付けるタスク';

/**
 * creatorPage: タスクを作る admin のページ。作ったタスクは、作成の途中で落ちても消す。
 * taskUrl: コメントの無いタスクの詳細の URL。テストごとに作る。
 */
const test = base.extend<{ creatorPage: Page; taskUrl: string }>({
  // 準備の途中で時間切れになった fixture は後始末が動かないので、後始末を taskUrl と分けている。
  creatorPage: async ({ browser }, use) => {
    // タスクを作れるのは admin だけなので、テスト本体の role とは別のブラウザコンテキストで作る。
    const page = await openPageAs(browser, 'admin');
    await use(page);
    // 残すと、後に流れるタスク一覧のスクリーンショットに写ってしまう。
    await deleteTasksByTitle(page.request, [TASK_TITLE]);
    await page.context().close();
  },
  taskUrl: async ({ creatorPage }, use) => {
    await use(await createTask(creatorPage));
  },
});

test.use({ storageState: storageStatePath('member') });

test('コメントが 1 件も無いタスクの詳細には「コメントはまだありません。」と表示される', async ({
  page,
  taskUrl,
}) => {
  await page.goto(taskUrl);
  await expect(commentsOf(page).getByText('コメントはまだありません。')).toBeVisible();
});

test('タスクの詳細に、そのタスクのコメントが古い順にすべて表示される', async ({
  page,
  browser,
  taskUrl,
}) => {
  await page.goto(taskUrl);
  await postComment(page, '最初のコメント');
  await postComment(page, '次のコメント');
  await postComment(page, '最後のコメント');

  const adminPage = await openPageAs(browser, 'admin');
  await adminPage.goto(taskUrl);
  await expectComments(adminPage, ['最初のコメント', '次のコメント', '最後のコメント']);

  // ほかのタスクには出ない。
  await adminPage.goto('/tasks');
  await adminPage.getByRole('link', { name: 'サンプルタスク #1', exact: true }).click();
  await expect(commentsOf(adminPage).getByText('コメントはまだありません。')).toBeVisible();
  await adminPage.context().close();
});

for (const role of roles) {
  test.describe(role, () => {
    test.use({ storageState: storageStatePath(role) });

    test(`${role} がコメントを投稿すると、一覧の末尾に加わって入力欄が空になり、再読み込みしても残っている`, async ({
      page,
      taskUrl,
    }) => {
      await page.goto(taskUrl);
      await postComment(page, '先に投稿したコメント');
      await expectComments(page, ['先に投稿したコメント']);

      await commentInputOf(page).fill('後に投稿したコメント');
      await submitComment(page);
      await expectComments(page, ['先に投稿したコメント', '後に投稿したコメント']);
      await expect(commentInputOf(page)).toHaveValue('');

      await page.reload();
      await expectComments(page, ['先に投稿したコメント', '後に投稿したコメント']);
    });
  });
}

test('コメントに投稿者の user_sub・投稿日時・本文が表示され、自分のコメントにだけ「自分」と付く', async ({
  page,
  browser,
  taskUrl,
}) => {
  const adminPage = await openPageAs(browser, 'admin');
  await adminPage.goto(taskUrl);
  await postComment(adminPage, '管理者からの連絡');
  await adminPage.context().close();

  await page.goto(taskUrl);
  const startedAt = Date.now();
  await postComment(page, 'メンバーからの返事');
  await expect(commentItemsOf(page)).toHaveCount(2);

  const others = commentItemsOf(page).filter({ hasText: '管理者からの連絡' });
  await expect(others.getByText('admin-user')).toBeVisible();
  await expect(others.getByText('自分', { exact: true })).toHaveCount(0);

  const mine = commentItemsOf(page).filter({ hasText: 'メンバーからの返事' });
  await expect(mine.getByText('member-user')).toBeVisible();
  await expect(mine.getByText('自分', { exact: true })).toBeVisible();

  const postedAt = readDateTime(await mine.innerText());
  // 表示は分までなので、投稿を始めた分の頭から今までに入っていればよい。
  expect(postedAt).toBeGreaterThanOrEqual(Math.floor(startedAt / 60_000) * 60_000);
  expect(postedAt).toBeLessThanOrEqual(Date.now());
});

test('コメントの改行はそのまま表示され、HTML とリンクは文字として表示される', async ({
  page,
  taskUrl,
}) => {
  const body = ['1 行目', '', '<b>太字</b>', 'https://example.com/'].join('\n');

  await page.goto(taskUrl);
  await postComment(page, body);

  const item = commentItemsOf(page);
  await expect(item).toHaveCount(1);
  // toContainText は改行を空白とみなして比べるので、表示上の改行を含む innerText を直接比べる。
  expect(await item.innerText()).toContain(body);
  await expect(item.getByRole('link')).toHaveCount(0);
});

test('空白だけのコメントは投稿できない', async ({ page, taskUrl }) => {
  await page.goto(taskUrl);
  await commentInputOf(page).fill(' \n　');
  await submitComment(page);

  // 投稿されないことは待っても確かめられないので、次の投稿だけが残ることで確かめる。
  await postComment(page, '空白ではないコメント');
  await page.reload();
  await expectComments(page, ['空白ではないコメント']);
});

test('コメントは 2,000 文字まで投稿でき、2,001 文字は投稿できない', async ({ page, taskUrl }) => {
  await page.goto(taskUrl);
  await commentInputOf(page).fill('長'.repeat(2001));
  await submitComment(page);

  await postComment(page, '可'.repeat(2000));
  await page.reload();
  await expectComments(page, ['可'.repeat(2000)]);
});

test('コメントの投稿に失敗すると、エラーが表示され、入力した内容は残る', async ({
  page,
  taskUrl,
}) => {
  await page.goto(taskUrl);
  await expect(commentsOf(page)).toBeVisible();
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST') await route.fulfill({ status: 500 });
    else await route.fallback();
  });

  await commentInputOf(page).fill('失敗しても残したいコメント');
  await submitComment(page);

  await expect(commentsOf(page).getByText('コメントの投稿に失敗しました')).toBeVisible();
  await expect(commentInputOf(page)).toHaveValue('失敗しても残したいコメント');
});

/** 一覧のコメントが、この本文のものだけで、この順に並んでいることを確かめる。 */
async function expectComments(page: Page, bodies: string[]): Promise<void> {
  // 配列を渡した toContainText は、ほかの項目が混ざっていても通る。件数も固定する。
  await expect(commentItemsOf(page)).toHaveCount(bodies.length);
  await expect(commentItemsOf(page)).toContainText(bodies);
}

async function postComment(page: Page, body: string): Promise<void> {
  await commentInputOf(page).fill(body);
  await submitComment(page);
  // 成功すると入力欄が空になる。待たずに次を入力すると、その入力が消されてしまう。
  await expect(commentInputOf(page)).toHaveValue('');
}

async function submitComment(page: Page): Promise<void> {
  await commentsOf(page).getByRole('button', { name: '投稿' }).click();
}

function commentItemsOf(page: Page) {
  return commentsOf(page).getByRole('listitem');
}

function commentInputOf(page: Page) {
  return commentsOf(page).getByRole('textbox', { name: 'コメントを入力' });
}

function commentsOf(page: Page) {
  return page
    .getByRole('region', { name: 'タスク詳細' })
    .getByRole('region', { name: 'コメント', exact: true });
}

/** 画面の日時（例: 2026/07/01 09:00）を読む。ブラウザのタイムゾーンは playwright.config.ts で固定している。 */
function readDateTime(text: string): number {
  const match = /(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2})/u.exec(text);
  return match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:00+09:00`) : NaN;
}

async function openPageAs(browser: Browser, role: Role): Promise<Page> {
  const context = await browser.newContext({ storageState: storageStatePath(role) });
  return context.newPage();
}

async function createTask(page: Page): Promise<string> {
  await page.goto('/tasks/new');
  await page.getByLabel('タイトル').fill(TASK_TITLE);
  // 応答の前に落ちると、後片付けが一覧を調べた後にタスクができて残ることがある。
  const created = page.waitForResponse((response) => response.request().method() === 'POST');
  await page.getByRole('button', { name: '作成' }).click();
  await created;
  await expect(
    page.getByRole('region', { name: 'タスク詳細' }).getByText(TASK_TITLE),
  ).toBeVisible();
  return page.url();
}
