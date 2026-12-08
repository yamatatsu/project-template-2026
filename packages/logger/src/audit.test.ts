import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { auditLog } from './audit.ts';
import { runInRequestScope } from './logger.ts';
import { captureStdout } from './test-support.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('auditLog', () => {
  it('logType=audit と action / outcome / actor / target を 1 レコードに出す', () => {
    const out = captureStdout();

    auditLog({
      action: 'task.deleted',
      outcome: 'success',
      actor: { userSub: 'user-1', role: 'admin' },
      target: { type: 'task', id: 'task-1' },
    });

    expect(out.records()[0]).toMatchObject({
      logType: 'audit',
      message: 'task.deleted',
      action: 'task.deleted',
      outcome: 'success',
      actor: { userSub: 'user-1', role: 'admin' },
      target: { type: 'task', id: 'task-1' },
    });
  });

  it('リクエストスコープのキー（requestId / userSub）を引き継ぐ', () => {
    const out = captureStdout();

    runInRequestScope({ requestId: 'r-1' }, () => {
      auditLog({ action: 'authz.denied', outcome: 'failure', reason: 'missing-permission' });
    });

    expect(out.records()[0]).toMatchObject({ requestId: 'r-1', reason: 'missing-permission' });
  });

  // 監査ログをアプリログと同じインスタンスで出すと、運用がノイズ削減で warn に上げた瞬間に
  // 証跡が黙って消える。専用インスタンスにレベルを焼き込んである根拠がこれ。
  it('LOG_LEVEL=warn でアプリログが黙っても監査ログは残る', async () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    vi.resetModules();
    const { auditLog: freshAuditLog } = await import('./audit.ts');
    const { logger: freshLogger } = await import('./logger.ts');
    const out = captureStdout();

    freshLogger.info('診断ログ');
    freshAuditLog({ action: 'task.created', outcome: 'success' });

    expect(out.records()).toEqual([expect.objectContaining({ action: 'task.created' })]);
  });
});
