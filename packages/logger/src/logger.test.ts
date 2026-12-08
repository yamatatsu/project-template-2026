import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { appendRequestKeys, logger, runInRequestScope } from './logger.ts';
import { captureStdout } from './test-support.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logger', () => {
  // Web Functions は level の文字列でログを選り分けるので、pino 既定の数値では出さない。
  it('message・大文字の level・ISO の timestamp で 1 行 JSON を出す', () => {
    const out = captureStdout();

    logger.info({ answer: 42 }, 'hello');

    const [record] = out.records();
    expect(record).toMatchObject({ level: 'INFO', message: 'hello', answer: 42 });
    expect(new Date(String(record?.['timestamp'])).toISOString()).toBe(record?.['timestamp']);
    expect(record).not.toHaveProperty('pid');
    expect(record).not.toHaveProperty('hostname');
  });

  it('Error は error キーに type・message・stack で載る', () => {
    const out = captureStdout();

    logger.error({ error: new Error('boom') }, 'failed');

    expect(out.records()[0]).toMatchObject({
      message: 'failed',
      error: { type: 'Error', message: 'boom', stack: expect.any(String) },
    });
  });
});

describe('runInRequestScope', () => {
  it('スコープのキーがログに載る', () => {
    const out = captureStdout();

    runInRequestScope({ requestId: 'r-1' }, () => {
      logger.info('hello');
    });

    expect(out.records()[0]).toMatchObject({ message: 'hello', requestId: 'r-1' });
  });

  // これが無いと並行リクエストで他人の userSub が自分のログに載る。
  it('並行するスコープのキーは互いに混ざらない', async () => {
    const out = captureStdout();

    const request = async (requestId: string, userSub: string, delayMs: number) =>
      runInRequestScope({ requestId }, async () => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        appendRequestKeys({ userSub });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        logger.info('done');
      });

    await Promise.all([request('r-a', 'user-a', 20), request('r-b', 'user-b', 1)]);

    expect(out.records()).toEqual([
      expect.objectContaining({ requestId: 'r-b', userSub: 'user-b' }),
      expect.objectContaining({ requestId: 'r-a', userSub: 'user-a' }),
    ]);
  });

  // 監査ログの logType / action が同じリクエストのアクセスログに混ざり、`filter logType = "audit"` が壊れる。
  it('1 行分のフィールドはスコープに残らず、後続の行に漏れない', () => {
    const out = captureStdout();

    runInRequestScope({ requestId: 'r-1' }, () => {
      logger.info({ logType: 'audit' }, 'first');
      logger.info('second');
    });

    expect(out.records()[1]).toMatchObject({ message: 'second', requestId: 'r-1' });
    expect(out.records()[1]).not.toHaveProperty('logType');
  });
});

describe('appendRequestKeys', () => {
  it('スコープ外の呼び出しは捨てられ、以降のログに漏れない', () => {
    const out = captureStdout();

    appendRequestKeys({ userSub: 'leaked' });
    logger.info('after');

    expect(out.records()[0]).not.toHaveProperty('userSub');
  });
});
