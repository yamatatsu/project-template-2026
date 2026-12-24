import { test as setup } from '@playwright/test';

import { roles, storageStatePath } from './roles.ts';

// role ごとに oidc-server-mock の画面からログインし、Cookie を保存して各テストで使い回す。
for (const role of roles) {
  setup(`login as ${role}`, async ({ page, baseURL }) => {
    await page.goto('/');
    // ユーザー名とパスワードは docker/oidc-server-mock/users.json の事前定義ユーザー。
    await page.getByLabel('Username').fill(role);
    await page.getByLabel('Password').fill(role);
    await page.getByRole('button', { name: 'Login' }).click();
    await page.waitForURL(`${baseURL}/**`);
    await page.context().storageState({ path: storageStatePath(role) });
  });
}
