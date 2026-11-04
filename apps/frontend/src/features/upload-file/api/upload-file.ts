import type { FileNodeResponse } from '@/entities/file-node';
import { client } from '@/shared/api';

/**
 * アップロードの 3 段（docs/specs/file-storage.md）。バイトは API を経由せず、
 * ② はブラウザから S3 へ直接 PUT する（ADR 0002）。
 */
export async function uploadFile({
  parentId,
  name,
  file,
}: {
  parentId: string;
  name: string;
  file: File;
}): Promise<FileNodeResponse> {
  // ① 行を pending で作成し、presigned PUT を発行する。
  const startRes = await client.files.$post({
    json: {
      parentId,
      name,
      kind: 'file',
      contentType: file.type || 'application/octet-stream',
      size: file.size,
    },
  });
  if (!startRes.ok) {
    throw new Error('アップロードの開始に失敗しました');
  }
  const startBody = await startRes.json();
  // POST /files はフォルダ作成とアップロード開始を振り分ける直和なので、レスポンス型も合併に
  // なる。この呼び出しは常に kind: 'file' で送るため upload チケット形が返る前提で絞り込む。
  if (!('upload' in startBody)) {
    throw new Error('アップロード開始のレスポンス形式が不正です');
  }
  const ticket = startBody;

  // ② ブラウザ → S3 へ直接 PUT する（API は経由しない）。
  const putRes = await fetch(ticket.upload.url, {
    method: ticket.upload.method,
    headers: ticket.upload.headers,
    body: file,
  });
  if (!putRes.ok) {
    throw new Error('アップロードに失敗しました');
  }

  // ③ アップロード完了を確定する。
  const confirmRes = await client.files[':id'].uploaded.$post({
    param: { id: ticket.file.id },
    json: { expectedVersion: ticket.file.meta.version },
  });
  if (!confirmRes.ok) {
    throw new Error('アップロードの確定に失敗しました');
  }
  return confirmRes.json();
}
