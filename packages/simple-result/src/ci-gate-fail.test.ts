import { expect, it } from 'vite-plus/test';

// ci-gate がテストの失敗でマージを止めることの確認用。マージしない。
it('fails on purpose', () => {
  expect(1).toBe(2);
});
