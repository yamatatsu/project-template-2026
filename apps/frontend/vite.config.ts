/// <reference types="vite-plus" />
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, lazyPlugins } from 'vite-plus';

export default defineConfig({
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
    port: 5001,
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
});
