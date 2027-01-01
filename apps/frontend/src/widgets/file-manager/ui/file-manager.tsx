import { Filemanager, Willow } from '@svar-ui/react-filemanager';
import type { FilePreview, IApi } from '@svar-ui/react-filemanager';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { fetchFileNodes, searchFileNodes } from '@/entities/file-node';
import { hasPermission, sessionQuery } from '@/entities/session';
import { downloadFile, fetchContentUrl, openFile } from '@/features/download-file';
import { createFolder, deleteFileNode, relocateFileNode } from '@/features/manage-file-node';
import { uploadFile } from '@/features/upload-file';

import { createFileManagerHandlers } from '../model/handlers';
import type { FmBridgeApi, FmManagedEntity } from '../model/handlers';
import { isPreviewableExtension, toFmEntity } from '../model/mapping';
import type { FmEntity } from '../model/mapping';

import '@svar-ui/react-filemanager/all.css';
import './file-manager.css';

// widget（IApi）の getFile は IParsedEntity | null を返す。uuid / version はこちらが追加した
// プロパティで、IEntity の型上は any なので実行時に確かめる。toFmEntity が必ず載せるため、
// 欠けているならストアへの供給側のバグ（回復させない）。
function toManagedEntity(entity: NonNullable<ReturnType<IApi['getFile']>>): FmManagedEntity {
  const uuid: unknown = entity.uuid;
  const version: unknown = entity.version;
  if (typeof uuid !== 'string' || typeof version !== 'number') {
    throw new Error(`file manager entity ${entity.id} lacks uuid/version`);
  }
  return { id: entity.id, parent: entity.parent, name: entity.name, uuid, version };
}

function toBridgeApi(api: IApi): FmBridgeApi {
  return {
    getFile: (id) => {
      const entity = api.getFile(id);
      return entity ? toManagedEntity(entity) : null;
    },
    exec: (action, payload) => {
      void api.exec(action, payload);
    },
    getState: () => {
      const { panels, activePanel } = api.getState();
      return {
        panels: (panels ?? []).map((panel) => ({ path: panel.path ?? '/' })),
        activePanel: activePanel ?? 0,
      };
    },
  };
}

/**
 * ツリーの根の uuid が揃ってから中身をマウントする。widget はルートをパス `'/'` としてしか
 * 持たず、サーバの実体（uuid）はセッションから受け取るしかないため。
 */
export function FileManagerWidget() {
  const { data: session } = useQuery(sessionQuery());

  if (!session) {
    return null;
  }
  // file:write を持たないユーザー（member）には書き込み操作の UI を出さない。これは UX であって
  // 門番ではない —— 実際の拒否はサーバ側 RBAC の 403（apps/backend/CLAUDE.md）。
  return (
    <FileManager
      rootFileNodeId={session.rootFileNodeId}
      readonly={!hasPermission(session, 'file:write')}
    />
  );
}

/**
 * SVAR File Manager のラップ。api の intercept 配線をここに閉じる
 * （FSD の widget 層に閉じる）。ツリーの表示状態は widget のストアだけが持ち、
 * TanStack Query とは二重管理しない（ADR 0001）。
 */
function FileManager({ rootFileNodeId, readonly }: { rootFileNodeId: string; readonly: boolean }) {
  const [rootData, setRootData] = useState<FmEntity[] | null>(null);
  const previewUrls = useRef(new Map<string, string>());
  const [, forcePreviewRerender] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void fetchFileNodes(rootFileNodeId).then((nodes) => {
      if (!cancelled) {
        setRootData(nodes.map((node) => toFmEntity(node, '/')));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [rootFileNodeId]);

  function init(api: IApi) {
    const handlers = createFileManagerHandlers(toBridgeApi(api), {
      rootFileNodeId,
      fetchFileNodes,
      searchFileNodes,
      createFolder,
      relocateFileNode,
      deleteFileNode,
      uploadFile,
      downloadFile,
      openFile,
      // トースト等のユーザー通知は shared/ui に無いため、当面はコンソールに残すだけに留める。
      onError: (error) => {
        console.error('file manager action failed', error);
      },
    });

    api.intercept('request-data', handlers.handleRequestData);
    api.intercept('filter-files', handlers.handleFilterFiles);
    api.intercept('download-file', handlers.handleDownloadFile);
    api.intercept('open-file', handlers.handleOpenFile);

    // readonly が落とすのはメニュー項目と「Add New」ボタンだけで、ドラッグ＆ドロップの
    // アップロード領域は残る（SVAR 2.6.0）。拒否されると分かっている要求を投げないよう、
    // 書き込みアクションはここで握りつぶす（最終的な門番はサーバ側 RBAC の 403 のまま）。
    const cancel = () => false as const;
    api.intercept('create-file', readonly ? cancel : handlers.handleCreateFile);
    api.intercept('rename-file', readonly ? cancel : handlers.handleRenameFile);
    api.intercept('move-files', readonly ? cancel : handlers.handleMoveFiles);
    api.intercept('delete-files', readonly ? cancel : handlers.handleDeleteFiles);
    // copy-files はスコープ外（menuOptions でメニューからも落とす）。
  }

  // previews() は string | null を同期で返す必要がある一方、presigned URL の発行は非同期。
  // 発行済みならキャッシュを返し、未発行ならバックグラウンドで発行してから再描画を促す
  // （まずは素朴な割り切りで進める）。
  function previews(file: FilePreview): string | null {
    if (file.type !== 'file' || !file.ext || !isPreviewableExtension(file.ext)) {
      return null;
    }
    const uuid: unknown = file.uuid;
    if (typeof uuid !== 'string' || !uuid) {
      return null;
    }
    const cached = previewUrls.current.get(uuid);
    if (cached) {
      return cached;
    }
    fetchContentUrl(uuid, 'inline')
      .then(({ url }) => {
        previewUrls.current.set(uuid, url);
        forcePreviewRerender((n) => n + 1);
      })
      .catch(() => {
        // プレビュー取得の失敗はアイコン表示へフォールバックするだけで良い。
      });
    return null;
  }

  if (rootData === null) {
    return null;
  }

  return (
    <Willow fonts={false}>
      <Filemanager
        init={init}
        data={rootData}
        icons="simple"
        previews={previews}
        readonly={readonly}
      />
    </Willow>
  );
}
