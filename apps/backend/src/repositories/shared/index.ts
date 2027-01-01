import { setTimeout as sleep } from 'node:timers/promises';

import { logger } from '@icasu/logger';
import { err, ok, type Result } from '@icasu/simple-result';
import { type Column, sql } from 'drizzle-orm';

// レコードのメタデータ（版・監査タイムスタンプ）は業務ルールと直交する永続化の関心なので、
// ドメイン型に載せず repo が値と対にして運ぶ。値の決定（版の初期値・増分・タイムスタンプ）も
// 各 repo に閉じる（docs/specs/optimistic-lock.md）。
export type Persisted<T> = {
  value: T;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

// 新規行の版の起点。
export const INITIAL_VERSION = 1;

/**
 * 楽観ロックの版を DB 側で 1 つ進める SQL 片。CAS の `WHERE version = expectedVersion` と同じ UPDATE 文で
 * 使うことで、版の一致判定と増分が 1 文の中で原子的に起きる。マッチした行では version === expectedVersion
 * なので、DB 側の `version + 1` はアプリが計算する `expectedVersion + 1` と必ず一致する。
 */
export function incrementVersion({ version }: { version: Column }) {
  return sql`${version} + 1`;
}

/**
 * DB 行（フラット）を、ドメイン値と記録メタデータの対に写す。「ドメイン型 = 行から記録列を除いたもの」
 * という対応が成り立つ間だけ使える（行にドメインへ写さない列を足した entity は個別 mapper に戻す）。
 */
export function toPersisted<Row extends RecordColumns>(
  row: Row,
): Persisted<Omit<Row, keyof RecordColumns>> {
  const { version, createdAt, updatedAt, ...value } = row;
  return { value, version, createdAt, updatedAt };
}

type RecordColumns = { version: number; createdAt: Date; updatedAt: Date };

/**
 * 単一の書き込みを実行し、DSQL が競合で中断したら null を返す。CAS が 0 行だったときの null と合流させ、
 * 呼び出し側に「割り込まれた」の 1 通りだけを扱わせる。
 */
export async function nullOnDataConflict<T>(write: () => Promise<T>): Promise<T | null> {
  try {
    return await retryOnTransientAbort(write);
  } catch (cause) {
    if (isDataConflictError(cause)) return null;
    throw cause;
  }
}

/**
 * データの競合（OC000）以外の理由で DSQL に中断された処理を、最初からやり直す。使い切ったら投げる。読み取りも
 * 中断されるので、DB を使う処理はすべてこれか `nullOnDataConflict` / `retryOnSerializationFailure` に通す。
 *
 * `run` にはトランザクション全体か、トランザクションの外の 1 文を渡す。中断されたトランザクションの中の文だけを
 * やり直しても成功しない。
 */
export function retryOnTransientAbort<T>(run: () => Promise<T>): Promise<T> {
  return retryWhile((cause) => isSerializationFailure(cause) && !isDataConflictError(cause), run);
}

/**
 * `retryOnTransientAbort` に加えて、データの競合（OC000）もやり直す。競合したまま使い切ったら `'conflict'` を返す。
 * 競合をやり直してよい操作は docs/specs/optimistic-lock.md「競合も再試行する 2 つの操作」で決めている。
 */
export async function retryOnSerializationFailure<T>(
  run: () => Promise<T>,
): Promise<Result<T, 'conflict'>> {
  try {
    return ok(await retryWhile(isSerializationFailure, run));
  } catch (cause) {
    if (isDataConflictError(cause)) return err('conflict');
    throw cause;
  }
}

async function retryWhile<T>(
  isRetryable: (cause: unknown) => boolean,
  run: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      // 前の試行が失敗したときだけ次を始めるので、並行にはできない。
      // oxlint-disable-next-line no-await-in-loop
      return await run();
    } catch (cause) {
      if (!isRetryable(cause)) throw cause;
      if (attempt === MAX_ATTEMPTS) {
        // 競合（409 になる）は正常系なので残さない。
        if (!isDataConflictError(cause)) {
          logger.warn({ ocCode: findOcCode(cause), attempts: attempt }, 'dsql retries exhausted');
        }
        throw cause;
      }
    }
    // ぶつかった相手と同じ間隔でやり直すと、またぶつかる。待ち時間を散らす。
    // oxlint-disable-next-line no-await-in-loop
    await sleep(Math.random() * RETRY_BASE_DELAY_MS * 2 ** attempt);
  }
}

const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 25;

function isSerializationFailure(cause: unknown): boolean {
  return findDriverError(cause)?.code === PG_SERIALIZATION_FAILURE_CODE;
}

/**
 * Aurora DSQL の OCC が、同じ行への同時書き込みを検出して中断したか（docs/specs/optimistic-lock.md
 * 「DSQL の OCC abort」）。SQLSTATE はほかの理由の中断と共通の 40001 で、区別はメッセージにしか出ない。
 */
export function isDataConflictError(cause: unknown): boolean {
  return isSerializationFailure(cause) && findOcCode(cause) === 'OC000';
}

function findOcCode(cause: unknown): string | undefined {
  return findDriverError(cause)?.message.match(/\bOC\d+\b/)?.[0];
}

/**
 * `unique(parent_id, name)` への TOCTOU レース（存在確認と書き込みの間に別の作成/リネームが
 * 割り込む）を検出する。呼び出し側は OCC abort と同じ「割り込まれた」扱いにしてよい
 * （事前チェックを抜けた稀なケースの保険であり、頻出させない設計は各ルートの事前チェックが担う）。
 */
export function isUniqueViolationError(cause: unknown): boolean {
  return findDriverError(cause)?.code === PG_UNIQUE_VIOLATION_CODE;
}

const PG_SERIALIZATION_FAILURE_CODE = '40001';
const PG_UNIQUE_VIOLATION_CODE = '23505';

/**
 * drizzle-orm はクエリ失敗を必ず `DrizzleQueryError` でラップし、ドライバの生エラー（`code` を
 * 持つ）は `.cause` に入る（node-postgres・PGlite どちらも共通、実測確認済み）。トップレベルの
 * `code` だけを見ると、409 に倒すべき競合が素通りして 500 になる。
 */
function findDriverError(cause: unknown): { code: unknown; message: string } | undefined {
  let current: unknown = cause;
  // 循環参照や異常に深いチェーンへの防御として辿る段数に上限を設ける。
  for (let depth = 0; depth < 10 && current !== null && typeof current === 'object'; depth++) {
    const { code, message } = current as { code?: unknown; message?: unknown };
    if (code !== undefined) return { code, message: String(message) };
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
