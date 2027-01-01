import { fileURLToPath } from 'node:url';

import { defineConfig, devices } from '@playwright/test';

// ポートと接続先はリポジトリルートの .env（worktree ごとに `vp run local:env` で作る）から読む。
// CI のように .env が無く環境変数だけで渡す場合もあるので、無ければ読まない。
const root = fileURLToPath(new URL('../..', import.meta.url));
try {
  process.loadEnvFile(`${root}.env`);
} catch {
  // .env が無い環境では、環境変数と下の既定値で動かす。
}

const apiPort = process.env.PORT ?? '3001';
const appPort = process.env.DEV_PORT ?? '5001';
const browserPort = process.env.PLAYWRIGHT_PORT ?? '3333';
const baseURL = `http://localhost:${appPort}`;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './tests',
  // 既定のパスはテストランナーの OS 名を含み、macOS と CI（Linux）で別の基準画像になってしまう。
  // 描画はどちらもコンテナ内の同じブラウザなので、OS 名を外して 1 枚にする。
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{ext}',
  // 既定の 0.2 は、淡い背景や枠線の色の変化を見逃す。次の 2 つの実測の間に置く（灰色なら 3 階調の差までを許す）。
  // - 変更が無くても出る差: 最大 0.0076（2 階調）。同じマシンでは揺らがないが、CPU が違う手元（arm64）と
  //   CI（x64）では、半透明の色や文字の縁の丸めが変わる。
  // - 検出したい差: 最小 0.019（5 階調。サイドバーの背景 #fafafa と白）。
  expect: { toHaveScreenshot: { threshold: 0.012 } },
  globalSetup: './global-setup.ts',
  // 全テストが 1 つの DB を共有し、DB の初期化は実行の最初の 1 回だけなので、並列にはしない。
  workers: 1,
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    // ブラウザは docker-compose の playwright サービスで動かす（理由は docker-compose.yml）。
    // <loopback> でホストの localhost をブラウザに見せ、アプリ・OIDC mock・Garage に届かせる。
    connectOptions: {
      wsEndpoint: `ws://127.0.0.1:${browserPort}/`,
      exposeNetwork: '<loopback>',
    },
    // 日時の表示とフォントの選ばれ方をマシンによらず揃える。
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'auth', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['auth'],
    },
  ],
  webServer: [
    {
      command: 'vp run @icasu/backend#start',
      cwd: root,
      // 未ログインの /me は 401 を返す。Playwright は 401 も「起動済み」とみなす。
      url: `http://localhost:${apiPort}/me`,
      reuseExistingServer: !isCI,
      timeout: 60_000,
    },
    {
      command: 'vp run @icasu/frontend#dev',
      cwd: root,
      url: baseURL,
      reuseExistingServer: !isCI,
      timeout: 60_000,
    },
  ],
});
