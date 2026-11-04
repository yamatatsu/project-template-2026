import { describe, expect, it } from 'vite-plus/test';

import { isOccAbortError, isUniqueViolationError } from './index.ts';

// drizzle-orm はクエリ失敗を必ず DrizzleQueryError でラップし、ドライバの生エラー（code を持つ）
// は .cause に入る（node-postgres・PGlite どちらも実測確認済み）。トップレベルの code だけを
// 見ると検出できないことの回帰テスト。

describe('isOccAbortError', () => {
  it('detects OC001 nested one level in .cause (drizzle のラップ形)', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: 'OC001', message: 'OC001 - can not serialize access' };
    expect(isOccAbortError(wrapped)).toBe(true);
  });

  it('does not falsely match a differently coded error', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: '23503' };
    expect(isOccAbortError(wrapped)).toBe(false);
  });

  it('returns false for a plain, uncaused error', () => {
    expect(isOccAbortError(new Error('boom'))).toBe(false);
  });
});

describe('isUniqueViolationError', () => {
  it('detects 23505 nested one level in .cause', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: '23505', message: 'duplicate key value' };
    expect(isUniqueViolationError(wrapped)).toBe(true);
  });

  it('does not falsely match OC001', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: 'OC001' };
    expect(isUniqueViolationError(wrapped)).toBe(false);
  });
});
