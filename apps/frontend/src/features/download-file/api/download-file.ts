import type { ContentUrlResponse } from '@/entities/file-node';
import { client } from '@/shared/api';

export async function fetchContentUrl(
  id: string,
  disposition: 'inline' | 'attachment',
): Promise<ContentUrlResponse> {
  const res = await client.files[':id'].content.$get({ param: { id }, query: { disposition } });
  if (!res.ok) {
    throw new Error('URL の取得に失敗しました');
  }
  return res.json();
}

export async function downloadFile(id: string): Promise<void> {
  const { url } = await fetchContentUrl(id, 'attachment');
  window.open(url, '_self');
}

// inline を要求できるかはサーバのホワイトリストが最終判断する（フロントの分岐は往復を減らす
// UX 最適化）。ホワイトリスト外なら attachment として
// 返り、ブラウザはダウンロードにフォールバックする。
export async function openFile(id: string): Promise<void> {
  const { url } = await fetchContentUrl(id, 'inline');
  window.open(url, '_blank');
}
