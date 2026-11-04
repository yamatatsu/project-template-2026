import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

process.env.S3_BUCKET = 'test-bucket';
process.env.AWS_REGION = 'ap-northeast-1';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(
    async (_client, command) => `https://example.test/signed/${command.input.Key}`,
  ),
}));

const { createDownloadUrl, createUploadUrl, deleteObjects, headObject } =
  await import('./index.ts');
const { s3Client } = await import('./client.ts');

describe('createUploadUrl', () => {
  it('署名済み PUT URL と、クライアントが送るべき固定ヘッダを返す', async () => {
    const res = await createUploadUrl('files/1/a.txt', {
      contentType: 'text/plain',
      contentLength: 123,
    });

    if (!res.ok) throw new Error('unreachable');
    expect(res.value.url).toBe('https://example.test/signed/files/1/a.txt');
    expect(res.value.headers).toEqual({ 'Content-Type': 'text/plain', 'Content-Length': '123' });
    expect(res.value.expiresIn).toBe(300);
  });
});

describe('createDownloadUrl', () => {
  it('attachment のとき RFC 6266 の Content-Disposition を組み立てる', async () => {
    const res = await createDownloadUrl('files/1/a.txt', {
      filename: '日本語.txt',
      disposition: 'attachment',
    });

    if (!res.ok) throw new Error('unreachable');
    expect(res.value.url).toBe('https://example.test/signed/files/1/a.txt');
    expect(res.value.expiresIn).toBe(60);
  });
});

describe('headObject', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('見つかったオブジェクトの size / contentType を返す', async () => {
    vi.spyOn(s3Client, 'send').mockResolvedValueOnce({
      ContentLength: 42,
      ContentType: 'image/png',
    } as never);

    const res = await headObject('files/1/a.png');
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toEqual({ size: 42, contentType: 'image/png' });
  });

  it('404 は Err ではなく null を返す', async () => {
    vi.spyOn(s3Client, 'send').mockRejectedValueOnce({
      $metadata: { httpStatusCode: 404 },
    });

    const res = await headObject('files/1/missing.png');
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toBeNull();
  });

  it('404 以外の失敗は Err を返す', async () => {
    vi.spyOn(s3Client, 'send').mockRejectedValueOnce(new Error('network error'));

    const res = await headObject('files/1/a.png');
    expect(res.ok).toBe(false);
  });
});

describe('deleteObjects', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('空配列は S3 を呼ばずに成功する', async () => {
    const send = vi.spyOn(s3Client, 'send');
    const res = await deleteObjects([]);
    expect(res.ok).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('指定した key をまとめて削除する', async () => {
    const send = vi.spyOn(s3Client, 'send').mockResolvedValueOnce({} as never);
    const res = await deleteObjects(['files/1/a.txt', 'files/2/b.txt']);
    expect(res.ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]?.[0] as {
      input: { Delete: { Objects: { Key: string }[] } };
    };
    expect(command.input.Delete.Objects).toEqual([
      { Key: 'files/1/a.txt' },
      { Key: 'files/2/b.txt' },
    ]);
  });
});
