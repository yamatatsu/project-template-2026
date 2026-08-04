import { S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';

/**
 * S3 クライアント設定を組み立てる。
 *
 * - ローカル（Garage 等の S3 互換ストレージ）: `S3_ENDPOINT` を設定する。ワイルドカード DNS が
 *   無いため `forcePathStyle` を有効にする。認証情報も `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`
 *   で明示する（標準の `AWS_ACCESS_KEY_ID` 等とは別名にし、デプロイ用の実 AWS 認証情報と
 *   取り違えないようにする）。
 * - 本番（AWS S3）: `S3_ENDPOINT` は未設定。SDK 既定の解決（Lambda 実行ロール）に任せる。
 */
function buildClientConfig(): S3ClientConfig {
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.AWS_REGION;

  // SDK 既定の `WHEN_SUPPORTED` は S3 リクエストに CRC32 チェックサムを自動付与する。presign は
  // ボディを持たないまま署名するため「空ボディの CRC32」が署名済みクエリに焼き付き、実ファイルを
  // PUT したクライアントが必ず 400 になる。チェックサムが必須の API（DeleteObjects 等）には
  // `WHEN_REQUIRED` でも付くので、この設定で失うものは無い。
  const common: S3ClientConfig = { region, requestChecksumCalculation: 'WHEN_REQUIRED' };

  if (!endpoint) {
    return common;
  }

  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  return {
    ...common,
    endpoint,
    forcePathStyle: true,
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
  };
}

export const s3Client = new S3Client(buildClientConfig());

/**
 * このパッケージが操作対象とする唯一のバケット。呼び出し時に読む（`@icasu/db/client` の
 * `DATABASE_URL` 解決と同じ遅延失敗にする）。モジュール読み込み時に読んで即座に落とすと、
 * このパッケージを import するだけの経路（ルーティングの組み立てなど、実際には S3 を叩かない
 * テストや合成点）まで env 未設定で壊れてしまう。
 */
export function getBucket(): string {
  const value = process.env.S3_BUCKET;
  if (!value) {
    throw new Error('missing required environment variable: S3_BUCKET');
  }
  return value;
}
