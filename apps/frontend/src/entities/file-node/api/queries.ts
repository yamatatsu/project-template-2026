import { client } from '@/shared/api';

import type { FileNodeResponse, FileNodeSearchHit } from '../model/file-node';

/** フォルダ直下の一覧を取得する。ルート直下も例外にせず、`/me` が配るルートの uuid を渡す。 */
export async function fetchFileNodes(parentId: string): Promise<FileNodeResponse[]> {
  const res = await client.files.$get({ query: { parentId } });
  if (!res.ok) {
    throw new Error('ファイル一覧の取得に失敗しました');
  }
  return res.json();
}

export async function searchFileNodes(q: string): Promise<FileNodeSearchHit[]> {
  const res = await client.files.search.$get({ query: { q } });
  if (!res.ok) {
    throw new Error('検索に失敗しました');
  }
  return res.json();
}
