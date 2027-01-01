import { expect, type Locator, type Page, test } from '@playwright/test';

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
  const addNew = page.getByRole('button', { name: 'Add New' });
  await expect(addNew).toBeVisible();
  await expectWebFont(addNew);
  await expectIconsDrawn(page);

  // プレビューは名前の無いボタンで開くので、アイコンのクラスで引く。
  await page.locator('.wxi-eye').click();
  await expect(page.getByText('Select file or folder to view details')).toBeVisible();
  await expectIconsDrawn(page);

  // ダイアログは画面の本体とは別の場所に描かれ、フォントの指定が届かないことがある。
  await addNew.click();
  await page.getByText('Add new folder').click();
  const dialogTitle = page.getByText('Enter folder name');
  await expect(dialogTitle).toBeVisible();
  await expectWebFont(dialogTitle);

  await page.waitForLoadState('networkidle');
  expect(externalUrls).toEqual([]);
});

/** 要素の書体が、読み込みに成功した Web フォントであること（端末のフォントで代用されていないこと）。 */
async function expectWebFont(target: Locator): Promise<void> {
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const unquote = (family: string) => family.trim().replaceAll(/^["']|["']$/gu, '');
        const family = unquote(getComputedStyle(element).fontFamily.split(',')[0] ?? '');
        const loaded = [...document.fonts].some(
          (font) => font.status === 'loaded' && unquote(font.family) === family,
        );
        return loaded ? 'loaded' : `読み込まれていない: ${family}`;
      }),
    )
    .toBe('loaded');
}

/** 画面に出ているファイル画面のアイコンに、どれも画像が割り当てられ、その画像を読み込めること。 */
async function expectIconsDrawn(page: Page): Promise<void> {
  const icons = page.locator('[class*="wxi-"]:visible');
  await expect(icons).not.toHaveCount(0);
  const broken = await icons.evaluateAll(async (elements) => {
    const results = await Promise.all(
      elements.map(async (element) => {
        const url = /^url\("(.+)"\)$/u.exec(getComputedStyle(element, '::before').maskImage)?.[1];
        if (url === undefined) return `${element.className}: 画像が無い`;
        const image = new Image();
        image.src = url;
        const drawn = await image.decode().then(
          () => true,
          () => false,
        );
        return drawn ? null : `${element.className}: 読み込めない`;
      }),
    );
    return results.filter((result) => result !== null);
  });
  expect(broken).toEqual([]);
}
