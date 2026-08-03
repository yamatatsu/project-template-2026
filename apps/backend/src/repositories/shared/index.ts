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

/** Aurora DSQL の OCC（楽観的並行性制御）が競合を検出したときのエラーコード。 */
const DSQL_OCC_ABORT_CODE = 'OC001';

/** Postgres の unique_violation。 */
const PG_UNIQUE_VIOLATION_CODE = '23505';

/**
 * drizzle-orm はクエリ失敗を必ず `DrizzleQueryError` でラップし、ドライバの生エラー（`code` を
 * 持つ）は `.cause` に入る（node-postgres・PGlite どちらも共通、実測確認済み）。トップレベルの
 * `code` だけを見ると DSQL の OC001 も Postgres の unique_violation も検出できず、409 に倒すべき
 * 競合が素通りして 500 になる。cause チェーンを辿って最初に見つかった `code` を返す。
 */
function extractErrorCode(cause: unknown): unknown {
  let current: unknown = cause;
  // 循環参照や異常に深いチェーンへの防御として辿る段数に上限を設ける。
  for (let depth = 0; depth < 10 && current !== null && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (code !== undefined) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * DSQL の OCC abort（`expectedVersion` の CAS 不一致とは別経路。書き込み集合が別の同時書き込みと
 * 重なったときに DB 側が中断する）かどうかを判定する。repo はこれを検出したら「割り込まれた」と
 * 同じ扱い（呼び出し側からは CAS ミスと区別せず、null / conflict として返す）にする
 * （docs/adr/0007-file-tree-parent-id.md「結果」・docs/specs/optimistic-lock.md）。
 */
export function isOccAbortError(cause: unknown): boolean {
  return extractErrorCode(cause) === DSQL_OCC_ABORT_CODE;
}

/**
 * `unique(parent_id, name)` への TOCTOU レース（存在確認と書き込みの間に別の作成/リネームが
 * 割り込む）を検出する。呼び出し側は OCC abort と同じ「割り込まれた」扱いにしてよい
 * （事前チェックを抜けた稀なケースの保険であり、頻出させない設計は各ルートの事前チェックが担う）。
 */
export function isUniqueViolationError(cause: unknown): boolean {
  return extractErrorCode(cause) === PG_UNIQUE_VIOLATION_CODE;
}
