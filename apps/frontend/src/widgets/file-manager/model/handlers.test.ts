import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileNodeResponse, FileNodeSearchHit, FolderResponse } from '@/entities/file-node';

import { createFileManagerHandlers } from './handlers';
import type { FmDeps, FmManagedEntity } from './handlers';

function folderNode(overrides: Partial<FmManagedEntity> = {}): FmManagedEntity {
  return { id: '/docs', uuid: 'uuid-docs', version: 1, name: 'docs', parent: '/', ...overrides };
}

function makeFakeApi(entities: Record<string, FmManagedEntity>) {
  return {
    getFile: (id: string) => entities[id] ?? null,
    exec: vi.fn((_action: string, _payload: Record<string, unknown>) => {}),
    getState: () => ({ panels: [{ path: '/docs' }], activePanel: 0 as const }),
  };
}

const ROOT_UUID = '00000000-0000-0000-0000-000000000000';

function makeFakeDeps() {
  return {
    rootFileNodeId: ROOT_UUID,
    fetchFileNodes: vi.fn(async (_parentId: string) => [] as FileNodeResponse[]),
    searchFileNodes: vi.fn(async (_q: string) => [] as FileNodeSearchHit[]),
    createFolder: vi.fn(
      async (_input: { parentId: string; name: string }) => ({}) as FolderResponse,
    ),
    relocateFileNode: vi.fn(
      async (_input: { id: string; parentId: string; name: string; expectedVersion: number }) =>
        ({}) as FileNodeResponse,
    ),
    deleteFileNode: vi.fn(async (_id: string) => undefined),
    uploadFile: vi.fn(
      async (_input: { parentId: string; name: string; file: File }) => ({}) as FileNodeResponse,
    ),
    downloadFile: vi.fn(async (_id: string) => undefined),
    openFile: vi.fn(async (_id: string) => undefined),
    onError: vi.fn((_error: unknown) => {}),
  } satisfies FmDeps;
}

// マイクロタスクのチェーン（.then().finally() 等）を待つための小さなヘルパ。
async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('handleRequestData', () => {
  it('resolves the root ("/") to rootFileNodeId — widget のルート要素は uuid を持たない', async () => {
    const api = makeFakeApi({});
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    const result = handlers.handleRequestData({ id: '/' });
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(deps.fetchFileNodes).toHaveBeenCalledWith(ROOT_UUID);
    expect(api.exec).toHaveBeenCalledWith('provide-data', { id: '/', data: [] });
  });

  it('resolves parentId from the uuid of the folder being opened', async () => {
    const api = makeFakeApi({ '/docs': folderNode() });
    const deps = makeFakeDeps();
    deps.fetchFileNodes.mockResolvedValueOnce([
      {
        id: 'uuid-file',
        parentId: 'uuid-docs',
        name: 'a.txt',
        createdBy: 'user-1',
        kind: 'file',
        size: 1,
        contentType: 'text/plain',
        meta: {
          version: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      } as FileNodeResponse,
    ]);
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleRequestData({ id: '/docs' });
    await flushMicrotasks();

    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-docs');
    const [, payload] = api.exec.mock.calls[0] as [string, { id: string; data: { id: string }[] }];
    expect(payload.data[0]?.id).toBe('/docs/a.txt');
  });
});

describe('handleFilterFiles', () => {
  it('does not intercept an empty query (widget の既定「前のモードへ戻す」に任せる)', () => {
    const api = makeFakeApi({});
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    const result = handlers.handleFilterFiles({ text: '' });

    expect(result).toBeUndefined();
    expect(deps.searchFileNodes).not.toHaveBeenCalled();
  });

  it('searches the backend and switches to search mode for a non-empty query', async () => {
    const api = makeFakeApi({});
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    const result = handlers.handleFilterFiles({ text: 'report' });
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(deps.searchFileNodes).toHaveBeenCalledWith('report');
    expect(api.exec).toHaveBeenCalledWith('set-mode', { mode: 'search' });
    expect(api.exec).toHaveBeenCalledWith('provide-data', expect.objectContaining({ id: '/docs' }));
  });
});

describe('handleCreateFile', () => {
  it('creates a folder when ev.file.file is absent', async () => {
    const api = makeFakeApi({ '/docs': folderNode() });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleCreateFile({ file: { name: 'new-folder' }, parent: '/docs' });
    await flushMicrotasks();

    expect(deps.createFolder).toHaveBeenCalledWith({ parentId: 'uuid-docs', name: 'new-folder' });
    expect(deps.uploadFile).not.toHaveBeenCalled();
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-docs');
  });

  it('creates a folder directly under the root', async () => {
    const api = makeFakeApi({});
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleCreateFile({ file: { name: 'new-folder' }, parent: '/' });
    await flushMicrotasks();

    expect(deps.createFolder).toHaveBeenCalledWith({ parentId: ROOT_UUID, name: 'new-folder' });
  });

  it('uploads when ev.file.file is present', async () => {
    const api = makeFakeApi({ '/docs': folderNode() });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);
    const file = new File(['x'], 'a.txt');

    handlers.handleCreateFile({ file: { name: 'a.txt', file }, parent: '/docs' });
    await flushMicrotasks();

    expect(deps.uploadFile).toHaveBeenCalledWith({ parentId: 'uuid-docs', name: 'a.txt', file });
    expect(deps.createFolder).not.toHaveBeenCalled();
  });
});

describe('handleRenameFile', () => {
  it('sends the uuid, current parent uuid, and current version as expectedVersion', async () => {
    const api = makeFakeApi({
      '/docs': folderNode({ parent: '/' }),
      '/docs/a.txt': {
        id: '/docs/a.txt',
        uuid: 'uuid-a',
        version: 2,
        name: 'a.txt',
        parent: '/docs',
      },
    });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleRenameFile({ id: '/docs/a.txt', name: 'b.txt' });
    await flushMicrotasks();

    expect(deps.relocateFileNode).toHaveBeenCalledWith({
      id: 'uuid-a',
      parentId: 'uuid-docs',
      name: 'b.txt',
      expectedVersion: 2,
    });
    // 失敗時も成功時も対象フォルダを取り直す（楽観的ロールバックを自前で書かない）。
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-docs');
  });

  it('two renames in a row both go through (bridge does not cache a stale version itself)', async () => {
    const entity: FmManagedEntity = {
      id: '/a.txt',
      uuid: 'uuid-a',
      version: 1,
      name: 'a.txt',
      parent: '/',
    };
    const api = makeFakeApi({ '/a.txt': entity });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleRenameFile({ id: '/a.txt', name: 'b.txt' });
    await flushMicrotasks();
    // 2 回目の呼び出し時点では widget 側が version を進めている前提（呼び出し元の責務）。
    entity.version = 2;
    handlers.handleRenameFile({ id: '/a.txt', name: 'c.txt' });
    await flushMicrotasks();

    expect(deps.relocateFileNode).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ expectedVersion: 1 }),
    );
    expect(deps.relocateFileNode).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ expectedVersion: 2 }),
    );
  });
});

describe('handleMoveFiles', () => {
  it('relocates each id to the target and refreshes both source and target folders', async () => {
    const api = makeFakeApi({
      '/dest': folderNode({ id: '/dest', uuid: 'uuid-dest', parent: '/' }),
      '/src/a.txt': { id: '/src/a.txt', uuid: 'uuid-a', version: 1, name: 'a.txt', parent: '/src' },
      '/src': folderNode({ id: '/src', uuid: 'uuid-src', parent: '/' }),
    });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleMoveFiles({ ids: ['/src/a.txt'], target: '/dest' });
    await flushMicrotasks();

    expect(deps.relocateFileNode).toHaveBeenCalledWith({
      id: 'uuid-a',
      parentId: 'uuid-dest',
      name: 'a.txt',
      expectedVersion: 1,
    });
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-dest');
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-src');
  });
});

describe('handleDeleteFiles', () => {
  it('deletes each id by uuid and refreshes the affected parent folders', async () => {
    const api = makeFakeApi({
      '/docs': folderNode({ parent: '/' }),
      '/docs/a.txt': {
        id: '/docs/a.txt',
        uuid: 'uuid-a',
        version: 1,
        name: 'a.txt',
        parent: '/docs',
      },
    });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleDeleteFiles({ ids: ['/docs/a.txt'] });
    await flushMicrotasks();

    expect(deps.deleteFileNode).toHaveBeenCalledWith('uuid-a');
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-docs');
  });
});

describe('handleDownloadFile / handleOpenFile', () => {
  it('resolve the widget id to a uuid before calling the backend', () => {
    const api = makeFakeApi({
      '/docs/a.txt': {
        id: '/docs/a.txt',
        uuid: 'uuid-a',
        version: 1,
        name: 'a.txt',
        parent: '/docs',
      },
    });
    const deps = makeFakeDeps();
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleDownloadFile({ id: '/docs/a.txt' });
    handlers.handleOpenFile({ id: '/docs/a.txt' });

    expect(deps.downloadFile).toHaveBeenCalledWith('uuid-a');
    expect(deps.openFile).toHaveBeenCalledWith('uuid-a');
  });
});

describe('error reporting', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reports and still refreshes the folder when the backend call fails (409 等)', async () => {
    const api = makeFakeApi({
      '/docs': folderNode({ parent: '/' }),
      '/docs/a.txt': {
        id: '/docs/a.txt',
        uuid: 'uuid-a',
        version: 1,
        name: 'a.txt',
        parent: '/docs',
      },
    });
    const deps = makeFakeDeps();
    deps.relocateFileNode.mockRejectedValueOnce(new Error('Version conflict'));
    const handlers = createFileManagerHandlers(api, deps);

    handlers.handleRenameFile({ id: '/docs/a.txt', name: 'b.txt' });
    await flushMicrotasks();

    expect(deps.onError).toHaveBeenCalled();
    expect(deps.fetchFileNodes).toHaveBeenCalledWith('uuid-docs');
  });
});
