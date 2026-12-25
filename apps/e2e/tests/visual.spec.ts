import { expect, type Page, test } from '@playwright/test';

import { storageStatePath } from './roles.ts';

// 主要な画面の見た目の回帰を、基準画像（tests/__screenshots__/）との比較で検出する。
// 画面は seed の状態（global-setup で日時を固定）を前提にする。

const viewports = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
} as const;

test.use({ storageState: storageStatePath('admin') });
// 描画は決定的なので、差分は再試行しても消えない。CI の再試行で実行時間を倍にしない。
test.describe.configure({ retries: 0 });

for (const [device, viewport] of Object.entries(viewports)) {
  test.describe(device, () => {
    test.use({ viewport });

    test('タスク一覧', async ({ page }) => {
      await page.goto('/tasks');
      await expect(
        page.getByRole('link', { name: 'サンプルタスク #1', exact: true }),
      ).toBeVisible();
      await expectScreen(page, `tasks-${device}`);
    });

    test('タスク詳細', async ({ page }) => {
      await page.goto('/tasks');
      await page.getByRole('link', { name: 'サンプルタスク #2', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'タスク詳細' })).toBeVisible();
      await expectScreen(page, `task-detail-${device}`);
    });

    test('タスク作成フォーム', async ({ page }) => {
      await page.goto('/tasks/new');
      await expect(page.getByRole('heading', { name: 'タスクを作成' })).toBeVisible();
      await expectScreen(page, `task-new-${device}`);
    });

    test('ユーザー一覧', async ({ page }) => {
      await page.goto('/users');
      await expect(page.getByRole('link', { name: 'admin-user' })).toBeVisible();
      await expectScreen(page, `users-${device}`);
    });

    // 詳細は更新日を映すので、users.spec.ts がロールを変える member-user ではなく admin-user を撮る。
    test('ユーザー詳細', async ({ page }) => {
      await page.goto('/users');
      await page.getByRole('link', { name: 'admin-user' }).click();
      await expect(page.getByRole('heading', { name: 'ユーザー詳細' })).toBeVisible();
      await expectScreen(page, `user-detail-${device}`);
    });

    test('ロール変更フォーム', async ({ page }) => {
      await page.goto('/users');
      await page
        .getByRole('row', { name: 'admin-user' })
        .getByRole('link', { name: 'ロール変更' })
        .click();
      await expect(page.getByRole('heading', { name: 'ロールを変更' })).toBeVisible();
      await expectScreen(page, `user-edit-${device}`);
    });

    test('ファイル', async ({ page }) => {
      await page.goto('/files');
      await expect(page.getByRole('heading', { name: 'ファイル' })).toBeVisible();
      await expectScreen(page, `files-${device}`);
    });
  });
}

test.describe('member', () => {
  test.use({ storageState: storageStatePath('member') });

  for (const [device, viewport] of Object.entries(viewports)) {
    test.describe(device, () => {
      test.use({ viewport });

      test('タスク一覧（閲覧のみ）', async ({ page }) => {
        await page.goto('/tasks');
        await expect(
          page.getByRole('link', { name: 'サンプルタスク #1', exact: true }),
        ).toBeVisible();
        await expectScreen(page, `tasks-readonly-${device}`);
      });
    });
  }
});

async function expectScreen(page: Page, name: string): Promise<void> {
  // 読み込み中の表示やフォントの差し替えが残った状態で撮らない。
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true });
}
