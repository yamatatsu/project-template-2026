/// <reference types="vite-plus" />
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, lazyPlugins, loadEnv } from 'vite-plus';

export default defineConfig(({ mode }) => {
  // 接頭辞 '' で読むのは、VITE_ 無しの変数をクライアントバンドルへ露出させずに config だけで使うため。
  // シェルの環境変数も含まれ、.env より優先される。
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '');

  return {
    plugins: lazyPlugins(() => [
      // ルーティングは FSD の app レイヤーの責務。routes と生成物 routeTree.gen.ts を
      // app/ 配下に閉じ込め、トップレベルに FSD 非レイヤーの src/routes/ を作らない。
      // tanstackRouter は react より前に置く必要がある。
      tanstackRouter({
        target: 'react',
        routesDirectory: './src/app/routes',
        generatedRouteTree: './src/app/routeTree.gen.ts',
      }),
      react(),
      tailwindcss(),
    ]),
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      // 他の開発者・worktree とポートが衝突する環境向けに .env で上書きできる。
      port: parsePort(env.DEV_PORT, 5001),
      proxy: {
        // 開発時は JSON API 呼び出しをバックエンドへ転送する。先頭 `/api` は除去して
        // Hono に `/me`・`/tasks` を見せる（本番の CloudFront Function と同じ挙動）。
        '/api': {
          target: 'http://localhost:3001',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
        // OAuth のブラウザ遷移（login/callback/logout）。Hono のマウント位置に合わせ、
        // プレフィックスは除去せずそのまま転送する。
        '/auth': {
          target: 'http://localhost:3001',
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/__tests__/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
    },
  };
});

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  // config の読み込みは Vite が throw で中断する境界。typo のまま既定ポートで黙って起動させない。
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`ポート番号が不正です: ${value}`);
  }
  return port;
}
