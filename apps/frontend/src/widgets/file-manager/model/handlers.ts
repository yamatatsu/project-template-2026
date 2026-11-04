import type { FileNodeResponse, FileNodeSearchHit } from '@/entities/file-node';

import { toFmEntity, toFmSearchEntity } from './mapping';

/**
 * widget（SVAR Filemanager）のストアが持つ要素のうち、この配線が読む範囲だけを型で切り出す。
 * `parent` は widget が自動で付与する親の widget id、`uuid` / `version` はこちらが追加した
 * プロパティ（`mapping.ts` の `FmEntity` 参照）。
 */
export type FmManagedEntity = {
  id: string;
  uuid: string;
  version: number;
  name: string;
  parent: string;
};

/** widget の `IApi` のうち、この配線が使う範囲だけを切り出したインタフェース（単体テスト用）。 */
export interface FmBridgeApi {
  getFile(id: string): FmManagedEntity | null;
  exec(action: string, payload: Record<string, unknown>): void;
  getState(): { panels: { path: string }[]; activePanel: 0 | 1 };
}

export type FmDeps = {
  /**
   * widget のルート（パス `'/'`）に対応するサーバ側フォルダの uuid。ルート要素は widget が
   * 内部で生成するもので、サーバから受け取った行ではないため `uuid` を載せられない。
   */
  rootFileNodeId: string;
  fetchFileNodes: (parentId: string) => Promise<FileNodeResponse[]>;
  searchFileNodes: (q: string) => Promise<FileNodeSearchHit[]>;
  createFolder: (input: { parentId: string; name: string }) => Promise<FileNodeResponse>;
  relocateFileNode: (input: {
    id: string;
    parentId: string;
    name: string;
    expectedVersion: number;
  }) => Promise<FileNodeResponse>;
  deleteFileNode: (id: string) => Promise<void>;
  uploadFile: (input: { parentId: string; name: string; file: File }) => Promise<FileNodeResponse>;
  downloadFile: (id: string) => Promise<void>;
  openFile: (id: string) => Promise<void>;
  onError?: (error: unknown) => void;
};

/**
 * SVAR の `api.intercept()` へ渡すハンドラ一式を組み立てる。すべて `return false` で widget の
 * 既定動作をキャンセルし、成功・失敗を問わず対象フォルダを `request-data` 相当で取り直す
 * （楽観的更新のロールバックを自前で書かない）。
 * `fm` / `deps` を注入する構成にしているのは、実 widget を使わずここだけを単体テストするため
 * （api を偽物にしてブリッジ関数だけを叩く）。
 */
export function createFileManagerHandlers(fm: FmBridgeApi, deps: FmDeps) {
  const reportError = deps.onError ?? (() => {});

  function requireEntity(widgetId: string): FmManagedEntity {
    const entity = fm.getFile(widgetId);
    if (!entity) {
      // widget が対象の要素を持たずにアクションを起こすことは無い（不変条件違反）。
      throw new Error(`file manager: unknown widget id: ${widgetId}`);
    }
    return entity;
  }

  /**
   * widget の id（パス文字列）をサーバの uuid に写す。ここが両者の唯一の変換点。ルート要素
   * （`'/'`）だけ特別扱いが要るのは、それが widget 内部で生成された要素でサーバの行から作られて
   * おらず、uuid を載せられないため。
   */
  function resolveUuid(widgetId: string): string {
    return widgetId === '/' ? deps.rootFileNodeId : requireEntity(widgetId).uuid;
  }

  function refreshFolder(widgetId: string): void {
    deps
      .fetchFileNodes(resolveUuid(widgetId))
      .then((nodes) => {
        fm.exec('provide-data', { id: widgetId, data: nodes.map((n) => toFmEntity(n, widgetId)) });
      })
      .catch(reportError);
  }

  return {
    /** クライアントは開こうとしている行を直前の一覧で既に持っているので「パス→行」の解決は起きない。 */
    handleRequestData: (ev: { id: string }): false => {
      refreshFolder(ev.id);
      return false;
    },

    /** 空文字は widget 既定の「前のモードへ戻す」挙動に任せる（intercept せず抜ける）。 */
    handleFilterFiles: (ev: { text: string }): false | undefined => {
      if (!ev.text) {
        return undefined;
      }
      const { panels, activePanel } = fm.getState();
      const currentPanel = panels[activePanel];
      if (!currentPanel) {
        return false;
      }
      const id = currentPanel.path;
      deps
        .searchFileNodes(ev.text)
        .then((hits) => {
          fm.exec('set-mode', { mode: 'search' });
          fm.exec('provide-data', { id, data: hits.map(toFmSearchEntity) });
        })
        .catch(reportError);
      return false;
    },

    /** `ev.file.file` の有無でアップロード開始とフォルダ作成を振り分ける（widget 側の唯一の分岐）。 */
    handleCreateFile: (ev: { file: { name: string; file?: File }; parent: string }): false => {
      const parentUuid = resolveUuid(ev.parent);
      const task = ev.file.file
        ? deps.uploadFile({ parentId: parentUuid, name: ev.file.name, file: ev.file.file })
        : deps.createFolder({ parentId: parentUuid, name: ev.file.name });
      task.then(() => refreshFolder(ev.parent)).catch(reportError);
      return false;
    },

    handleRenameFile: (ev: { id: string; name: string }): false => {
      const entity = requireEntity(ev.id);
      const parentUuid = resolveUuid(entity.parent);
      deps
        .relocateFileNode({
          id: entity.uuid,
          parentId: parentUuid,
          name: ev.name,
          expectedVersion: entity.version,
        })
        .catch(reportError)
        .finally(() => refreshFolder(entity.parent));
      return false;
    },

    /** 複数選択の移動は N 回叩く（原子的でない割り切り）。移動元・移動先の両方を取り直す。 */
    handleMoveFiles: (ev: { ids: string[]; target: string }): false => {
      const targetUuid = resolveUuid(ev.target);
      const affectedFolders = new Set<string>([ev.target]);
      Promise.all(
        ev.ids.map((id) => {
          const entity = requireEntity(id);
          affectedFolders.add(entity.parent);
          return deps.relocateFileNode({
            id: entity.uuid,
            parentId: targetUuid,
            name: entity.name,
            expectedVersion: entity.version,
          });
        }),
      )
        .catch(reportError)
        .finally(() => {
          for (const widgetId of affectedFolders) refreshFolder(widgetId);
        });
      return false;
    },

    /** 複数選択の削除は N 回叩く（原子的でない割り切り）。 */
    handleDeleteFiles: (ev: { ids: string[] }): false => {
      const affectedFolders = new Set<string>();
      Promise.all(
        ev.ids.map((id) => {
          const entity = requireEntity(id);
          affectedFolders.add(entity.parent);
          return deps.deleteFileNode(entity.uuid);
        }),
      )
        .catch(reportError)
        .finally(() => {
          for (const widgetId of affectedFolders) refreshFolder(widgetId);
        });
      return false;
    },

    handleDownloadFile: (ev: { id: string }): false => {
      deps.downloadFile(requireEntity(ev.id).uuid).catch(reportError);
      return false;
    },

    handleOpenFile: (ev: { id: string }): false => {
      deps.openFile(requireEntity(ev.id).uuid).catch(reportError);
      return false;
    },
  };
}
