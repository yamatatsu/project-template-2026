import type { InferResponseType } from 'hono/client';

import type { client } from '@/shared/api';

/**
 * Hono RPC のレスポンスから導出した file-node の型。JSON シリアライズ後の形なので、
 * 日時は文字列になる（`meta.createdAt` / `meta.updatedAt`）。
 */
export type FileNodeResponse = InferResponseType<typeof client.files.$get, 200>[number];
export type FileNodeSearchHit = InferResponseType<typeof client.files.search.$get, 200>[number];
export type ContentUrlResponse = InferResponseType<
  (typeof client.files)[':id']['content']['$get'],
  200
>;

// POST /files はフォルダ作成とアップロード開始を 1 endpoint で振り分けるため（サーバ側の直和。
// docs/specs/file-storage.md「アップロードの 3 段」）、RPC の 201 レスポンス型は両方の形の合併になる。
// 実際にどちらが返るかはリクエストの kind で決まるので、レスポンス側にしか無いプロパティ
// （`upload` / `kind`）で絞り込む（`entities/file-node/api/queries.ts` 参照）。
type PostFilesResponse = InferResponseType<typeof client.files.$post, 201>;
export type UploadTicketResponse = Extract<PostFilesResponse, { upload: unknown }>;
export type FolderResponse = Extract<PostFilesResponse, { kind: 'folder' }>;
