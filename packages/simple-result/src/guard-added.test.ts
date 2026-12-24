import { expect, it } from 'vite-plus/test';

import { ok } from './index.ts';

// guarded-paths の確認用（テストの追加だけでは警告が出ないこと）。マージしない。
it('ok は成功を作る', () => {
  expect(ok(2).ok).toBe(true);
});
