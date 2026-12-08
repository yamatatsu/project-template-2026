import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    env: {
      // 監査ログは LOG_LEVEL では黙らないので、監査ログまで含めて黙らせるこの変数を使う
      // （理由は `docs/specs/logs.md`）。
      LOG_SILENT: 'true',
    },
  },
});
