import { expect, test } from '@playwright/test';

import { storageStatePath } from '../roles.ts';

test.use({ storageState: storageStatePath('admin') });

test('ファイル画面は、外部のドメインへ通信せずに、フォントとアイコンを表示する', async ({
  page,
}) => {
  const externalUrls: string[] = [];
  page.on('request', (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (protocol.startsWith('http') && hostname !== 'localhost') externalUrls.push(request.url());
  });

  await page.goto('/files');
  await expect(page.getByRole('button', { name: 'Add New' })).toBeVisible();
  // ダイアログは画面の本体とは別の場所に描かれ、フォントの指定が届かないことがあるので、開いた状態まで確かめる。
  await page.getByRole('button', { name: 'Add New' }).click();
  await page.getByText('Add new folder').click();
  await expect(page.getByText('Enter folder name')).toBeVisible();
  await page.waitForLoadState('networkidle');

  expect(externalUrls).toEqual([]);
  // 読み込みに失敗したフォントは error になる。使われていないフォントは unloaded のまま残る。
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].map(({ family, status }) => ({ family, status }));
  });
  expect(fonts.filter(({ status }) => status === 'error')).toEqual([]);
  expect(fonts.filter(({ status }) => status === 'loaded')).not.toEqual([]);
});
