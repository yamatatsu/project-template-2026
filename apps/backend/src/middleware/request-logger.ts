import { randomUUID } from 'node:crypto';

import { logger, runInRequestScope } from '@icasu/logger';
import { createMiddleware } from 'hono/factory';

/**
 * リクエストスコープのロガーを確立し、全リクエストにアクセスログを 1 行出す。
 * 合成点の最外周に 1 回だけ差す（`/auth` 配下も覆うため）。ここが確立する `requestId` が、
 * アクセスログと監査ログを結ぶ相関キーになる。監査ログをここで出さない理由は `docs/specs/logs.md`。
 */
export const requestLogger = () =>
  createMiddleware(async (c, next) => {
    const isColdStart = coldStart;
    coldStart = false;

    const requestId = randomUUID();
    const startedAt = performance.now();

    await runInRequestScope({ requestId }, async () => {
      await next();
      logger.info(
        {
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          durationMs: Math.round(performance.now() - startedAt),
          coldStart: isColdStart,
        },
        'request',
      );
    });
  });

// 実行環境の初期化を挟んだ最初のリクエストか。レイテンシの外れ値を説明できるようアクセスログにだけ載せる。
// 並行リクエストでは「最初に到着した 1 件」だけが true になる（初期化を待った他の同時到着分は false）。
let coldStart = true;
