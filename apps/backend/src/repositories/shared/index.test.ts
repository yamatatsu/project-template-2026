import { describe, expect, it, vi } from 'vite-plus/test';

import {
  isDataConflictError,
  isUniqueViolationError,
  retryOnSerializationFailure,
} from './index.ts';

// drizzle-orm はクエリ失敗を必ず DrizzleQueryError でラップし、ドライバの生エラー（code を持つ）
// は .cause に入る（node-postgres・PGlite どちらも実測確認済み）。トップレベルの code だけを
// 見ると検出できないことの回帰テスト。

describe('isDataConflictError', () => {
  it('detects SQLSTATE 40001 with OC000 nested one level in .cause (drizzle のラップ形)', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = {
      code: '40001',
      message: 'change conflicts with another transaction (OC000)',
    };
    expect(isDataConflictError(wrapped)).toBe(true);
  });

  it.each([
    {
      name: 'a schema conflict (OC001)',
      cause: { code: '40001', message: 'schema has been updated by another transaction (OC001)' },
    },
    { name: 'another SQLSTATE', cause: { code: '23503', message: 'OC000' } },
  ])('does not match $name', ({ cause }) => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = cause;
    expect(isDataConflictError(wrapped)).toBe(false);
  });

  it('returns false for a plain, uncaused error', () => {
    expect(isDataConflictError(new Error('boom'))).toBe(false);
  });
});

describe('isUniqueViolationError', () => {
  it('detects 23505 nested one level in .cause', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: '23505', message: 'duplicate key value' };
    expect(isUniqueViolationError(wrapped)).toBe(true);
  });

  it('does not falsely match a DSQL conflict', () => {
    const wrapped = new Error('Failed query') as Error & { cause?: unknown };
    wrapped.cause = { code: '40001', message: '(OC000)' };
    expect(isUniqueViolationError(wrapped)).toBe(false);
  });
});

describe('retryOnSerializationFailure', () => {
  it('does not retry an error other than SQLSTATE 40001', async () => {
    const error = Object.assign(new Error('Failed query'), { cause: { code: '23505' } });
    const run = vi.fn().mockRejectedValue(error);

    await expect(retryOnSerializationFailure(run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
