import { PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { describe, expect, it } from 'vite-plus/test';

process.env.S3_BUCKET = 'test-bucket';
process.env.AWS_REGION = 'ap-northeast-1';
process.env.S3_ENDPOINT = 'http://localhost:3900';
process.env.S3_ACCESS_KEY_ID = 'test-access-key';
process.env.S3_SECRET_ACCESS_KEY = 'test-secret-key';

const { s3Client } = await import('./client.ts');

describe('s3Client', () => {
  it('presigned PUT URL にチェックサムを焼き付けない', async () => {
    const url = await getSignedUrl(
      s3Client,
      new PutObjectCommand({
        Bucket: 'test-bucket',
        Key: 'files/1/a.png',
        ContentType: 'image/png',
      }),
      { expiresIn: 300 },
    );

    // 署名時点ではボディが無いため、SDK 既定の自動チェックサムが載ると「空ボディの CRC32」が
    // 固定され、実ファイルを PUT したクライアントが必ず 400 になる。
    const query = new URL(url).searchParams;
    expect(query.get('x-amz-checksum-crc32')).toBeNull();
    expect(query.get('x-amz-sdk-checksum-algorithm')).toBeNull();
    expect(query.get('X-Amz-SignedHeaders')).not.toContain('checksum');
  });
});
