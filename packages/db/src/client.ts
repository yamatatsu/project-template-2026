import { logger } from '@icasu/logger';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';

import * as schema from './schema.ts';

/** DSQL へのプールが持つ接続の最大数。中断された処理を何回までやり直すかも、これで決まる（apps/backend）。 */
export const dbPoolMax = 10;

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
    // 1 プロセスが並行にクエリを投げると、接続 1 本では DB 待ちで直列化する。DSQL 側の接続数は
    // 「プロセス数 × max」になる。
    max: dbPoolMax,
    maxLifetimeSeconds: dsqlMaxLifetimeSeconds(),
    // DSQL のアイドル接続には費用がかからない。pg の既定（10 秒）で捨てると、少し間が空くたびに
    // TLS ハンドシェイクと IAM 認証をやり直すことになる。
    idleTimeoutMillis: 0,
    // 新規接続の確立と、プールの空き待ちの両方に効く上限。既定は無制限に待つ。API の実行タイムアウト
    // （30 秒。apps/iac）より短くして、打ち切られる前にエラーとしてログに残す。
    connectionTimeoutMillis: 10_000,
  };
}

/**
 * DSQL は接続を最長 60 分で切断する（トランザクションの途中でも）。切断済みの接続を掴まないよう、
 * 50〜55 分で先に捨てる。
 *
 * 幅を持たせるのは、同時に起動したプロセス群の再接続が重なり、クラスタの新規接続レート上限
 * （100 接続/秒）に達するのを避けるため。pg は寿命をプール単位でしか持てないので、ばらけるのは
 * プロセス間だけで、同じプール内の接続（最大 `max` 本）には同じ値が効く。
 */
function dsqlMaxLifetimeSeconds(): number {
  return Math.floor((50 + 5 * Math.random()) * 60);
}

const pool = new Pool(buildPoolConfig());

// アイドル中の接続がサーバやネットワーク側から切られると、pg は pool の 'error' を発火する。リスナーが
// 無いと未捕捉例外でプロセスごと落ち、処理中の他のリクエストも巻き込む。切れた接続は pg がプールから
// 外し、次のクエリで接続し直すので、記録だけする。
pool.on('error', ({ name, message, stack }) => {
  // pg は err に Client（接続設定やソケットを含む）を付けて渡すので、err を丸ごとログに渡さない。
  logger.warn({ error: { name, message, stack } }, 'idle db connection lost');
});

export const db = drizzle(pool, { schema });
