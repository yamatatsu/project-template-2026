import type { FileNodeResponse, FileNodeSearchHit } from '@/entities/file-node';

/**
 * widget（SVAR Filemanager）に見せる 1 要素。id はパス文字列（widget の要求。ADR 0001）で、
 * uuid / version はサーバの実体を運ぶための追加プロパティ（widget は楽観ロックの版を知らないため。
 * サーバはパスを知らないため。docs/specs/file-storage.md「ツリーの表現」）。
 */
export type FmEntity = {
  id: string;
  uuid: string;
  version: number;
  name: string;
  type: 'file' | 'folder';
  size?: number;
  date: Date;
  lazy?: boolean;
};

/**
 * widget に見せるパス id を、開いているフォルダの id（widget から渡される）と子の name から
 * 組み立てる。サーバはパスという概念を一切知らない（parentId だけで扱う）ので、パスの組み立ては
 * 常にフロントの責務。
 */
export function buildChildWidgetId(parentWidgetId: string, name: string): string {
  return parentWidgetId === '/' ? `/${name}` : `${parentWidgetId}/${name}`;
}

/** GET /files の 1 件を widget の要素に写す。 */
export function toFmEntity(node: FileNodeResponse, parentWidgetId: string): FmEntity {
  return {
    id: buildChildWidgetId(parentWidgetId, node.name),
    uuid: node.id,
    version: node.meta.version,
    name: node.name,
    type: node.kind,
    size: node.kind === 'file' ? node.size : undefined,
    date: new Date(node.meta.updatedAt),
    lazy: node.kind === 'folder',
  };
}

/**
 * 検索結果を widget の要素に写す。検索ヒットはツリー上のどこにあるか事前に分からないため、
 * widget の id にはサーバが組み立てた `path`（祖先を辿った表示用パス）をそのまま使う
 * （パスが現れるのはこの endpoint だけ）。
 */
export function toFmSearchEntity(hit: FileNodeSearchHit): FmEntity {
  return {
    id: hit.path,
    uuid: hit.id,
    version: hit.meta.version,
    name: hit.name,
    type: hit.kind,
    size: hit.kind === 'file' ? hit.size : undefined,
    date: new Date(hit.meta.updatedAt),
  };
}

/** previews() で inline プレビューを試みてよい拡張子（画像のみ。最終判断はサーバ）。 */
const PREVIEWABLE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

export function isPreviewableExtension(ext: string): boolean {
  return PREVIEWABLE_EXTENSIONS.has(ext.toLowerCase());
}
