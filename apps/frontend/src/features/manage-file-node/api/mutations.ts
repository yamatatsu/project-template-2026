import type { FileNodeResponse, FolderResponse } from '@/entities/file-node';
import { client } from '@/shared/api';

export async function createFolder({
  parentId,
  name,
}: {
  parentId: string;
  name: string;
}): Promise<FolderResponse> {
  const res = await client.files.$post({ json: { parentId, name, kind: 'folder' } });
  if (!res.ok) {
    throw new Error('フォルダの作成に失敗しました');
  }
  const body = await res.json();
  // POST /files は kind でフォルダ作成とアップロード開始を振り分ける直和なので、レスポンス型も
  // 合併になる。この呼び出しは常に kind: 'folder' で送るため folder 形が返る前提で絞り込む。
  if (!('kind' in body) || body.kind !== 'folder') {
    throw new Error('フォルダ作成のレスポンス形式が不正です');
  }
  return body;
}

/** リネームと移動は分けない（PUT はリソース全体の置換）。 */
export async function relocateFileNode({
  id,
  parentId,
  name,
  expectedVersion,
}: {
  id: string;
  parentId: string;
  name: string;
  expectedVersion: number;
}): Promise<FileNodeResponse> {
  const res = await client.files[':id'].$put({
    param: { id },
    json: { parentId, name, expectedVersion },
  });
  if (!res.ok) {
    throw new Error('名前の変更・移動に失敗しました');
  }
  return res.json();
}

export async function deleteFileNode(id: string): Promise<void> {
  const res = await client.files[':id'].$delete({ param: { id } });
  if (!res.ok) {
    throw new Error('削除に失敗しました');
  }
}
