import { dbPoolMax } from '@icasu/db/client';
import { logger } from '@icasu/logger';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import {
  isDataConflictError,
  isDeadlockError,
  isForeignKeyViolationError,
  isUniqueViolationError,
  retryOnSerializationFailure,
  retryOnTransientAbort,
} from './index.ts';

// drizzle-orm はクエリ失敗を必ず DrizzleQueryError でラップし、ドライバの生エラー（code を持つ）
// は .cause に入る（node-postgres・PGlite どちらも実測確認済み）。トップレベルの code だけを
// 見ると検出できないことの回帰テスト。

afterEach(() => vi.restoreAllMocks());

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

describe('isDeadlockError', () => {
  it.each([
    { code: '40P01', expected: true },
    { code: '40001', expected: false },
  ])('returns $expected for SQLSTATE $code nested in .cause', ({ code, expected }) => {
    const wrapped = new Error('Failed query', { cause: { code, message: 'deadlock detected' } });
    expect(isDeadlockError(wrapped)).toBe(expected);
  });
});

describe('isForeignKeyViolationError', () => {
  it.each([
    { code: '23503', expected: true },
    { code: '23505', expected: false },
    { code: '40001', expected: false },
  ])('returns $expected for SQLSTATE $code nested in .cause', ({ code, expected }) => {
    const wrapped = new Error('Failed query', { cause: { code, message: 'violates' } });
    expect(isForeignKeyViolationError(wrapped)).toBe(expected);
  });
});

describe('retryOnTransientAbort', () => {
  it.each(['(OC001)', '(OC002)', '(OC999)', 'no code'])(
    'retries SQLSTATE 40001 with %s until it succeeds',
    async (message) => {
      const run = vi
        .fn()
        .mockRejectedValueOnce(abortedBy(message))
        .mockRejectedValueOnce(abortedBy(message))
        .mockResolvedValue('done');

      await expect(retryOnTransientAbort(run)).resolves.toBe('done');
      expect(run).toHaveBeenCalledTimes(3);
    },
  );

  it('throws the last error and logs its OC code when every attempt fails', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const error = abortedBy('(OC002)');
    const run = vi.fn().mockRejectedValue(error);

    await expect(retryOnTransientAbort(run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(dbPoolMax + 1);
    expect(warn.mock.calls).toEqual([
      [{ ocCode: 'OC002', transientAborts: dbPoolMax + 1 }, 'dsql retries exhausted'],
    ]);
  });

  it.each([
    { name: 'a data conflict (OC000)', error: abortedBy('(OC000)') },
    { name: 'another SQLSTATE', error: abortedBy('(OC001)', 'XX000') },
  ])('does not retry $name', async ({ error }) => {
    const run = vi.fn().mockRejectedValue(error);

    await expect(retryOnTransientAbort(run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('retryOnSerializationFailure', () => {
  it('does not retry an error other than SQLSTATE 40001', async () => {
    const error = abortedBy('duplicate key value', '23505');
    const run = vi.fn().mockRejectedValue(error);

    await expect(retryOnSerializationFailure(run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('returns a conflict without logging when every attempt hits a data conflict (OC000)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const run = vi.fn().mockRejectedValue(abortedBy('(OC000)'));

    expect(await retryOnSerializationFailure(run)).toEqual({ ok: false, error: 'conflict' });
    expect(run).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('throws when every attempt is aborted for another reason', async () => {
    const error = abortedBy('(OC001)');
    const run = vi.fn().mockRejectedValue(error);

    await expect(retryOnSerializationFailure(run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(dbPoolMax + 1);
  });
});

/** drizzle がラップした形の、DSQL のエラー。 */
function abortedBy(message: string, code = '40001') {
  return Object.assign(new Error('Failed query'), { cause: { code, message } });
}
