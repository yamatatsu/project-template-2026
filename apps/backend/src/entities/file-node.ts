import { type Result, err, ok } from '@icasu/simple-result';

// ドメインの語彙（取りうる値の集合）の単一定義源。packages/db/src/schema.ts に複製がある
// （package は app を import できないため。既知の負債。taskStatusValues と同じ扱い）。
export const fileNodeKindValues = ['file', 'folder'] as const;
export const fileNodeStatusValues = ['pending', 'ready'] as const;
export type FileNodeKind = (typeof fileNodeKindValues)[number];
export type FileNodeStatus = (typeof fileNodeStatusValues)[number];

/** ルート行の固定 uuid。packages/db/src/schema.ts の同名定数と値を必ず揃える。 */
export const ROOT_FILE_NODE_ID = '00000000-0000-0000-0000-000000000000';

// 記録メタデータ（版・監査タイムスタンプ）はドメインに持たせない（docs/specs/optimistic-lock.md）。
type FileNodeBase = {
  id: string;
  // 親フォルダの uuid。ルート直下は ROOT_FILE_NODE_ID。
  parentId: string;
  name: string;
  createdBy: string;
};

/** folder は status を持たない（「folder は常に ready」という DB 上の縮退を型に持ち込まない）。 */
export type Folder = FileNodeBase & { kind: 'folder' };

/** storageKey は採番済みだが、実体はまだ S3 に無い（アップロードの 3 段の ① と ② の間）。 */
export type PendingFile = FileNodeBase & {
  kind: 'file';
  status: 'pending';
  storageKey: string;
};

/** HeadObject で検証済み。size / contentType はここで初めて存在する。 */
export type ReadyFile = FileNodeBase & {
  kind: 'file';
  status: 'ready';
  storageKey: string;
  size: number;
  contentType: string;
};

/**
 * 判別可能ユニオン。kind に値が増えたとき（symlink 等）に分岐漏れをコンパイラが指摘するよう、
 * 判別子（kind / status）で分ける（構造だけで分けると TypeScript の構造的部分型に負ける）。
 */
export type FileNode = Folder | PendingFile | ReadyFile;

export type CreateFolderCommand = {
  parentId: string;
  name: string;
  createdBy: string;
};

/** フォルダを組み立てる純粋関数（副作用なし・DB を触らない）。 */
export function createFolder(command: CreateFolderCommand, { id }: { id: string }): Folder {
  return { kind: 'folder', id, ...command };
}

export type CreateUploadTargetCommand = {
  parentId: string;
  name: string;
  createdBy: string;
};

/** アップロード先を確保する（storageKey は呼び出し側が採番して注入する）。 */
export function createUploadTarget(
  command: CreateUploadTargetCommand,
  { id, storageKey }: { id: string; storageKey: string },
): PendingFile {
  return { kind: 'file', status: 'pending', id, storageKey, ...command };
}

/**
 * アップロード完了を確定する。受け取れるのが PendingFile だけなので、二重アップロード
 * （既に ready の行への再確定）はドメイン関数を呼ぶ前に型で止まる。「ready の行への再確定を
 * 409 にする」のは業務判断（HTTP の都合）なのでルート層が持つ。
 */
export function markUploaded(
  file: PendingFile,
  { size, contentType }: { size: number; contentType: string },
): ReadyFile {
  return { ...file, status: 'ready', size, contentType };
}

export type RelocateTarget = { parentId: string; name: string };

/**
 * フォルダの移動先を検証して次状態を返す。フォルダは循環しうる（自分自身・自分の子孫の下へは
 * 移せない）ので Result にする。祖先を辿るのは DB を触るルート層の仕事なので、判定に要る
 * ancestorIds（移動先からルートまでの祖先 id 列）を引数で注入する。
 */
export function relocateFolder(
  folder: Folder,
  to: RelocateTarget,
  { ancestorIds }: { ancestorIds: string[] },
): Result<Folder, { type: 'cyclic-move' }> {
  if (to.parentId === folder.id || ancestorIds.includes(folder.id)) {
    return err({ type: 'cyclic-move' });
  }
  return ok({ ...folder, ...to });
}

/**
 * ファイルの移動先を適用する。ファイルは子孫を持たないので循環が起こりえず、失敗要因が無い
 * （Result にしない）。状態（pending / ready）は入出力で保つ。
 */
export function relocateFile<T extends PendingFile | ReadyFile>(file: T, to: RelocateTarget): T {
  return { ...file, ...to };
}
