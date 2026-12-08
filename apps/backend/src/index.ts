import { serve } from '@hono/node-server';
import { loadAuthConfigFromEnv } from '@icasu/backend-auth';
import { logger } from '@icasu/logger';

import { type AppType, createApp } from './app.ts';
import { readConfigSecret } from './config-secret.ts';

export type { AppType };

void main();

async function main(): Promise<void> {
  if (!(await applyConfigSecret())) {
    process.exitCode = 1;
    return;
  }

  // auth 設定全体を起動時に一括検証する。env の不足は最初の認証リクエスト時ではなく、
  // ここで（不足の一覧付きで）クラッシュさせる。
  const app = createApp({ auth: loadAuthConfigFromEnv() });

  serve({ fetch: app.fetch, ...listenAddress() }, (info) => {
    // リクエスト外なのでルートの logger を直接使う（リクエストスコープはまだ無い）。
    logger.info('server started', { address: info.address, port: info.port });
  });
}

/**
 * `API_CONFIG_SECRET_ID` があれば、そのシークレットの値を `process.env` に書き足す（ローカルでは未設定）。
 * 足せるのは静的 import より後に読まれるキーだけ（docs/specs/backend-architecture.md「1. 合成点と設定注入」）。
 */
async function applyConfigSecret(): Promise<boolean> {
  const secretId = process.env.API_CONFIG_SECRET_ID;
  if (!secretId) return true;

  const secret = await readConfigSecret(secretId);
  if (!secret.ok) {
    logger.error('failed to read config secret', { secretId, error: secret.error });
    return false;
  }
  Object.assign(process.env, secret.value);
  return true;
}

/**
 * Lambda Web Functions では runtime が `AWS_LAMBDA_HTTP_ENDPOINT`（`host:port`）を渡し、その番地への
 * listen を起動完了の判定に使う。別の番地で listen すると環境が Ready にならない。ローカルでは
 * 未設定なので `PORT` を使う。
 */
function listenAddress(): { hostname?: string; port: number } {
  const endpoint = process.env.AWS_LAMBDA_HTTP_ENDPOINT;
  if (!endpoint) return { port: Number(process.env.PORT ?? 3001) };
  const separator = endpoint.lastIndexOf(':');
  return { hostname: endpoint.slice(0, separator), port: Number(endpoint.slice(separator + 1)) };
}
