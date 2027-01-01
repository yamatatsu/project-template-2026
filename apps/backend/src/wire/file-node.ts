import type { FileNodeRow } from '@icasu/db/schema';
import { z } from 'zod';

import type { FileNode, Folder, PendingFile, ReadyFile } from '../entities/file-node.ts';
import type { Persisted } from '../repositories/types.ts';

// file-node がワイヤを越える形を 1 feature 1 ファイルにまとめる。方針は apps/backend/CLAUDE.md
// 「入力検証」「レスポンス」を参照。ワイヤにパスは出てこない（検索のヒットを除く）。
// status もワイヤに出さない（一覧・検索に出る行は常に ready。upload ticket の file は状態を
// 運ぶ必要が無い）。

// ── リクエスト（入力境界・decode）──────────────────────────────────────────────

// パス文字列を受け取らないので、パストラバーサルの入力面がそもそも存在しない（parentId は uuid）。
const fileNodeNameSchema = z
  .string()
  .min(1, 'name is required')
  .max(255)
  // "/" と制御文字（\x00-\x1f）を禁止する。正規表現に生の制御文字を書かず、コードポイントで
  // 判定する（oxlint の no-control-regex を回避するため）。1 文字ずつの判定なので、書記素ではなく
  // コードポイントに分解する spread が意図どおり。
  // oxlint-disable-next-line typescript/no-misused-spread
  .refine((name) => [...name].every((char) => char !== '/' && (char.codePointAt(0) ?? 0) > 0x1f), {
    message: '"/" and control characters are not allowed',
  })
  .refine((name) => name !== '.' && name !== '..', '"." and ".." are not allowed');

// RFC 9110 の media type（type/subtype）に緩く合致することだけを見る。そのまま署名に載り、
// ダウンロード時の Content-Type として返る（object-storage の createUploadUrl）。
const contentTypeSchema = z
  .string()
  .regex(/^[\w.+-]+\/[\w.+-]+$/, 'must be a type/subtype media type');

// presigned URL は発行後に認可を通らない bearer capability なので、発行時の検証が唯一の門になる
// （認可されたユーザーが S3 の単発 PUT 上限まで正規の経路で置けてしまうのを防ぐ）。
export const MAX_UPLOAD_SIZE_BYTES = 100 * 1024 * 1024;
const uploadSizeSchema = z.number().int().positive().max(MAX_UPLOAD_SIZE_BYTES);

export const fileNodeIdParamSchema = z.object({ id: z.uuid() });

export const fileNodeListQuerySchema = z.object({
  parentId: z.uuid(),
});

export const fileNodeSearchQuerySchema = z.object({
  q: z.string().min(1).max(255),
});

export const fileNodeContentQuerySchema = z.object({
  disposition: z.enum(['inline', 'attachment']),
});

// POST /files はフォルダ作成またはアップロード開始を kind で判別する直和。
const folderInputSchema = z.object({
  parentId: z.uuid(),
  name: fileNodeNameSchema,
  kind: z.literal('folder'),
});

const fileUploadInputSchema = z.object({
  parentId: z.uuid(),
  name: fileNodeNameSchema,
  kind: z.literal('file'),
  contentType: contentTypeSchema,
  size: uploadSizeSchema,
});

export const fileNodeInputSchema = z.discriminatedUnion('kind', [
  folderInputSchema,
  fileUploadInputSchema,
]);

// リネーム / 移動は分けない。PUT のボディは全体置換で、サーバは受信形から判別できない
// （widget のアクション分岐はフロントの intercept に閉じる）。名前は「置換後の位置
// （どこの下に・どの名前で置くか）＋前提の版」という境界の語彙で付ける（rename/move という
// widget のアクション名を持ち込まない）。
export const fileNodeLocationInputSchema = z.object({
  parentId: z.uuid(),
  name: fileNodeNameSchema,
  expectedVersion: z.number().int().positive(),
});

export const fileNodeUploadedInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
});

// ── レスポンス（出力境界・encode）──────────────────────────────────────────────

type FileNodeResponseBase = {
  id: string;
  // フロントは widget の要素にこれを載せて運ぶ（サーバはパスを知らない）。
  parentId: string;
  name: string;
  createdBy: string;
  meta: { version: number; createdAt: string; updatedAt: string };
};

// 読み取り系に出るのは ready の file だけ。size / contentType は必ず埋まっている
// （folder では常に無い・file では常に有る、を型でも言う。null で埋めない）。
export type FileNodeResponse =
  | (FileNodeResponseBase & { kind: 'folder' })
  | (FileNodeResponseBase & { kind: 'file'; size: number; contentType: string });

// 検索だけは、ヒットがどこにあるか分からないとユーザーが辿れないのでパスを添える
// （祖先を辿る再帰 CTE で組み立てる。この endpoint 以外にパスは出てこない）。
export type FileNodeSearchHit = FileNodeResponse & { path: string };

// アップロード開始の返り値。この時点の行は pending なので size / contentType を持たない
// （FileNodeResponse を使い回すと「まだ無い値」を null で埋めることになるので別型にする）。
export type PendingFileResponse = FileNodeResponseBase & { kind: 'file' };

export type UploadTicketResponse = {
  file: PendingFileResponse;
  upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresIn: number };
};

export type ContentUrlResponse = { url: string; expiresIn: number };

/** write 側（フォルダ作成・リネーム・移動・アップロード確定）。ドメインの直和から組む。 */
export function toFileNodeResponse(persisted: Persisted<Folder | ReadyFile>): FileNodeResponse {
  const base = toResponseBase(persisted);
  const { value } = persisted;
  if (value.kind === 'folder') {
    return { ...base, kind: 'folder' };
  }
  return { ...base, kind: 'file', size: value.size, contentType: value.contentType };
}

/** アップロード開始（POST /files の file）専用。ドメインの直和から組む。 */
export function toPendingFileResponse(persisted: Persisted<PendingFile>): PendingFileResponse {
  return { ...toResponseBase(persisted), kind: 'file' };
}

/**
 * read 側（一覧・検索）。drizzle 行から直接組む（mini-CQRS）。呼び出し側が `status = 'ready'` で
 * 絞り、ルート行を除いた行だけを渡す契約 —— 破られたら（ready の file に size/contentType が無い・作成者が
 * 無い）不変条件違反として throw する（DB の check 制約と合わせて実質到達しない）。
 */
export function rowToFileNodeResponse(row: FileNodeRow): FileNodeResponse {
  if (row.createdBy === null) {
    throw new Error(`file_nodes row without a creator (only the root row has none): ${row.id}`);
  }
  const base = {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    createdBy: row.createdBy,
    meta: {
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
  if (row.kind === 'folder') {
    return { ...base, kind: 'folder' };
  }
  if (row.size === null || row.contentType === null) {
    throw new Error(`inconsistent file_nodes row (ready file missing size/contentType): ${row.id}`);
  }
  return { ...base, kind: 'file', size: row.size, contentType: row.contentType };
}

/** 検索結果専用。祖先を辿って組み立てた path を rowToFileNodeResponse の結果に添える。 */
export function toFileNodeSearchHit(row: FileNodeRow, path: string): FileNodeSearchHit {
  return { ...rowToFileNodeResponse(row), path };
}

function toResponseBase(persisted: Persisted<FileNode>): FileNodeResponseBase {
  const { value, version, createdAt, updatedAt } = persisted;
  return {
    id: value.id,
    parentId: value.parentId,
    name: value.name,
    createdBy: value.createdBy,
    meta: { version, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() },
  };
}

// inline で開けるのは content-type のホワイトリスト内だけ（HTML 等を inline で開かせると
// S3(presign) オリジンでスクリプトが動く）。ホワイトリスト外は attachment に倒す。この判断の
// 門番はサーバ（フロント側の分岐は往復を減らす UX 最適化であって security boundary ではない）。
const INLINE_CONTENT_TYPE_WHITELIST = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

export function resolveDisposition(
  requested: 'inline' | 'attachment',
  contentType: string,
): 'inline' | 'attachment' {
  if (requested === 'attachment') return 'attachment';
  return INLINE_CONTENT_TYPE_WHITELIST.has(contentType) ? 'inline' : 'attachment';
}
