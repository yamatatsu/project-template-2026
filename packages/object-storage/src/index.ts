import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { type Result, err, ok } from '@icasu/simple-result';

import { getBucket, s3Client } from './client.ts';

// S3 アクセスをここへ閉じ込める根拠（apps/backend に置かない理由・env の直読みが許される理由）は
// docs/adr/0005-object-storage-package.md。`@aws-sdk/client-s3` の型は公開面に漏らさない
// （差し替え余地を残すため）。失敗は throw せず Result で返す（.claude/rules/result-type.md）。

// presigned URL は発行後に認可を通らない bearer capability なので、TTL の長さが唯一の防御になる
// （docs/adr/0003-presign-signature-in-url.md）。アップロードは転送に時間がかかるぶん長く、
// ダウンロード/プレビューは都度発行し直す前提で短くする。
const UPLOAD_URL_TTL_SECONDS = 5 * 60;
const DOWNLOAD_URL_TTL_SECONDS = 60;

export type ObjectStorageError = { type: 'request-failed'; cause: unknown };

export type UploadUrl = {
  url: string;
  headers: Record<string, string>;
  expiresIn: number;
};

export type DownloadUrl = {
  url: string;
  expiresIn: number;
};

/**
 * アップロード先の presigned PUT URL を発行する。`contentType` / `contentLength` は署名に固定され、
 * クライアントが PUT 時に別の値を送ると S3 が拒否する（呼び出し側の入力検証が唯一の門番）。
 */
export async function createUploadUrl(
  key: string,
  { contentType, contentLength }: { contentType: string; contentLength: number },
): Promise<Result<UploadUrl, ObjectStorageError>> {
  try {
    const command = new PutObjectCommand({
      Bucket: getBucket(),
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: UPLOAD_URL_TTL_SECONDS });
    return ok({
      url,
      // ContentType/ContentLength はコマンドに含めた時点で署名対象ヘッダになる。クライアントは
      // PUT 時にこれらを一字一句同じ値で送る必要がある。
      headers: { 'Content-Type': contentType, 'Content-Length': String(contentLength) },
      expiresIn: UPLOAD_URL_TTL_SECONDS,
    });
  } catch (cause) {
    return err({ type: 'request-failed', cause });
  }
}

/**
 * ダウンロード/プレビュー用の presigned GET URL を発行する。`disposition` と `filename` は
 * `Content-Disposition` として署名に固定され、S3 がそのままレスポンスヘッダに使う。
 */
export async function createDownloadUrl(
  key: string,
  { filename, disposition }: { filename: string; disposition: 'inline' | 'attachment' },
): Promise<Result<DownloadUrl, ObjectStorageError>> {
  try {
    const command = new GetObjectCommand({
      Bucket: getBucket(),
      Key: key,
      ResponseContentDisposition: buildContentDisposition(disposition, filename),
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: DOWNLOAD_URL_TTL_SECONDS });
    return ok({ url, expiresIn: DOWNLOAD_URL_TTL_SECONDS });
  } catch (cause) {
    return err({ type: 'request-failed', cause });
  }
}

/**
 * オブジェクトの実在と実バイト数を確認する。アップロード確定（docs/specs/file-storage.md
 * 「アップロードの 3 段」の③）専用。見つからないのは通常の結果なので `null`
 * （エラーではない）、S3 呼び出し自体の失敗だけを `Err` にする。
 */
export async function headObject(
  key: string,
): Promise<Result<{ size: number; contentType: string | null } | null, ObjectStorageError>> {
  try {
    const output = await s3Client.send(new HeadObjectCommand({ Bucket: getBucket(), Key: key }));
    // ContentLength は「アップロードが実際に完了したか」の検証対象そのものなので、欠落を 0 に
    // フォールバックしない（検証をすり抜けて size=0 の ready 行が静かに作られてしまう）。
    if (output.ContentLength === undefined) {
      return err({
        type: 'request-failed',
        cause: new Error('HeadObject response is missing ContentLength'),
      });
    }
    return ok({ size: output.ContentLength, contentType: output.ContentType ?? null });
  } catch (cause) {
    if (isNotFoundError(cause)) {
      return ok(null);
    }
    return err({ type: 'request-failed', cause });
  }
}

/** 複数オブジェクトを削除する。空配列は S3 を呼ばず成功扱い。 */
export async function deleteObjects(keys: string[]): Promise<Result<void, ObjectStorageError>> {
  if (keys.length === 0) {
    return ok(undefined);
  }
  try {
    await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: getBucket(),
        Delete: { Objects: keys.map((Key) => ({ Key })) },
      }),
    );
    return ok(undefined);
  } catch (cause) {
    return err({ type: 'request-failed', cause });
  }
}

/**
 * RFC 6266 準拠。`filename*`（UTF-8 拡張記法）を添えることで日本語名でも文字化けせずに保存できる
 * ようにしつつ、旧ブラウザ向けに ASCII 化した `filename` もフォールバックとして残す。
 */
function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  // 制御文字とダブルクォートだけを落とす最小限のサニタイズ（ヘッダインジェクション対策）。
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  const extended = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${extended}`;
}

function isNotFoundError(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null || !('$metadata' in cause)) return false;
  const metadata = cause.$metadata;
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    'httpStatusCode' in metadata &&
    metadata.httpStatusCode === 404
  );
}
