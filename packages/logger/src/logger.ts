import { AsyncLocalStorage } from 'node:async_hooks';

import { type LevelWithSilent, type Logger, type LoggerOptions, pino } from 'pino';

export type { Logger };

/** 持続キーに載せてよい値。構造体を丸ごと吐かせないようスカラーに限る（肥大と PII 混入の予防）。 */
export type LogKeys = Record<string, string | number | boolean>;

/**
 * アプリケーションログ。レベルは `LOG_LEVEL`（既定 info）で運用側が調整する。
 * リクエスト内でもこれをそのまま使う（リクエストスコープのキーは mixin が毎行に足す）。
 */
export const logger: Logger = createLogger(process.env.LOG_LEVEL);

/**
 * 監査ログの出力先。`audit.ts` からのみ使う（パッケージ内部）。
 * レベルを `LOG_LEVEL` から切り離して焼き込み、運用がアプリのログレベルを上げても証跡が消えないようにする。
 */
export const auditLogger: Logger = createLogger('info');

/**
 * `fn` をリクエストスコープで実行する。合成点の最外周ミドルウェアから 1 回だけ呼ぶ。
 * 1 プロセスが並行にリクエストを処理するので、キーは logger ではなくスコープに持つ（`docs/specs/logs.md`）。
 */
export function runInRequestScope<T>(keys: LogKeys, fn: () => T): T {
  return requestScope.run({ keys: { ...keys } }, fn);
}

/** 以降このリクエストの全ログに載るキーを足す（認証後に判明する `userSub` など）。 */
export function appendRequestKeys(keys: LogKeys): void {
  // スコープ外で呼ばれたら捨てる。足す先が無い（全リクエストに漏れる場所に書かない）。
  const scope = requestScope.getStore();
  if (!scope) return;
  Object.assign(scope.keys, keys);
}

function createLogger(level: string | undefined): Logger {
  return pino(
    {
      ...baseOptions(),
      // LOG_SILENT はテストで監査ログまで含めて黙らせる手段。本番では設定しない（設定すると証跡が消える）。
      level: process.env.LOG_SILENT === 'true' ? 'silent' : toLevel(level),
    },
    // pino.destination（sonic-boom）ではなく process.stdout に書く。Linux ではパイプへの書き込みが同期なので、
    // 実行環境が SIGTERM から 1 秒で止まってもバッファに残したログを失わない。テストで spy できる利点もある。
    process.stdout,
  );
}

/** 不正な値で pino が起動時に throw するのを避け、既定の info に倒す（ログ設定の誤りでサービスを止めない）。 */
function toLevel(level: string | undefined): LevelWithSilent {
  const levels: readonly LevelWithSilent[] = [
    'fatal',
    'error',
    'warn',
    'info',
    'debug',
    'trace',
    'silent',
  ];
  return levels.find((candidate) => candidate === level) ?? 'info';
}

/**
 * 出力の形。プラットフォーム（Lambda Web Functions）は `level` の文字列を見てログを落とすので、
 * pino 既定の数値（30）ではなく `"INFO"` で出す。
 */
function baseOptions(): LoggerOptions {
  const service = process.env.LOG_SERVICE_NAME;
  return {
    messageKey: 'message',
    errorKey: 'error',
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label.toUpperCase() }) },
    // pid / hostname は実行環境ごとに変わるだけで相関に使えないので載せない。
    base: service ? { service } : {},
    // pino は mixin の返り値にその行のフィールドを書き込んでからシリアライズする（既定の mixinMergeStrategy）。
    // スコープの実体を返すと 1 行分のフィールドが以降の全行に残るので、毎回コピーを渡す。
    mixin: () => ({ ...requestScope.getStore()?.keys }),
  };
}

interface RequestScope {
  readonly keys: LogKeys;
}

const requestScope = new AsyncLocalStorage<RequestScope>();
