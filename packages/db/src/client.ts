import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';

import * as schema from './schema.ts';

/**
 * pg のプール設定を組み立てる。
 *
 * - ローカル / コンテナの Postgres: `DATABASE_URL` を設定する（デフォルト）。
 * - Aurora DSQL: `DSQL_ENDPOINT` を設定する。DSQL には固定パスワードが無いため、
 *   新規接続のたびに署名し直した短命の IAM トークンで認証する。
 *   `@aws-sdk/dsql-signer` の import を遅延させているのは、ローカル開発で一切ロード
 *   させないため。
 */
function buildPoolConfig(): PoolConfig {
  const dsqlEndpoint = process.env.DSQL_ENDPOINT;
  const databaseUrl = process.env.DATABASE_URL;
  const dsqlRegion = process.env.DSQL_REGION;
  const awsRegion = process.env.AWS_REGION;
  const dsqlUser = process.env.DSQL_USER;
  const dsqlDatabase = process.env.DSQL_DATABASE;

  if (!dsqlEndpoint) {
    return { connectionString: databaseUrl };
  }

  const region = dsqlRegion ?? awsRegion;
  const user = dsqlUser ?? 'admin';

  return {
    host: dsqlEndpoint,
    port: 5432,
    user,
    database: dsqlDatabase ?? 'postgres',
    ssl: { rejectUnauthorized: true },
    // pg は async なプロバイダを受け付ける。新規接続のたびに呼ばれるため、IAM 認証
    // トークンは期限切れ前に透過的に更新される。
    password: async () => {
      const { DsqlSigner } = await import('@aws-sdk/dsql-signer');
      const signer = new DsqlSigner({ hostname: dsqlEndpoint, region });
      return user === 'admin'
        ? signer.getDbConnectAdminAuthToken()
        : signer.getDbConnectAuthToken();
    },
    max: 1,
    // DSQL は接続を最長 1 時間（ハードリミット）で強制切断する。切断由来のエラーを避けるため、
    // その手前でプール側から接続を作り直す。
    maxLifetimeSeconds: dsqlMaxConnectionLifetimeSeconds(),
    // Lambda 前提: 実行環境の生存中は接続を維持し、ウォーム呼び出し間で TLS ハンドシェイクと
    // IAM トークン発行をやり直さない。pg の既定（10 秒）だとアイドルで即切断され、呼び出しごとに
    // 再接続コストがかかる。
    idleTimeoutMillis: 0,
    // 接続バースト（100 conn/sec）のキューが捌けるのを待てるよう上限を設ける。既定の 0 は
    // 無制限待機になり、輻輳時にハングと区別がつかなくなる。
    connectionTimeoutMillis: 30_000,
  };
}

/**
 * DSQL 接続の最大寿命（秒）。ハードリミット（1 時間）の手前に置き、実行環境ごとにジッタを入れる。
 *
 * ジッタを入れるのは、同時刻に生成された接続の期限が一斉に来て再接続が 100 conn/sec の
 * レート制限に達する「thundering herd」を避けるため。本プールは接続 1 本（`max: 1`）なので
 * プール内では分散できないが、Lambda 実行環境ごとに本関数が評価されるため、フリート全体では
 * 環境間で期限がばらける。50〜55 分に収め、ハードリミットまで最低 5 分の余裕を残す。
 */
function dsqlMaxConnectionLifetimeSeconds(): number {
  const baseMinutes = 50;
  const jitterMinutes = 5 * Math.random();
  return Math.floor((baseMinutes + jitterMinutes) * 60);
}

const pool = new Pool(buildPoolConfig());

export const db = drizzle(pool, { schema });
