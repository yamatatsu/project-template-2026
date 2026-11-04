import { describe, expect, it } from 'vite-plus/test';

import {
  createFolder,
  createUploadTarget,
  markUploaded,
  relocateFile,
  relocateFolder,
} from './file-node.ts';
import type { Folder, PendingFile, ReadyFile } from './file-node.ts';

describe('createFolder / createUploadTarget', () => {
  it('creates a folder from the command', () => {
    const folder = createFolder(
      { parentId: 'root', name: 'docs', createdBy: 'user-1' },
      { id: 'folder-1' },
    );
    expect(folder).toEqual({
      kind: 'folder',
      id: 'folder-1',
      parentId: 'root',
      name: 'docs',
      createdBy: 'user-1',
    });
  });

  it('creates a pending file with the injected storageKey', () => {
    const file = createUploadTarget(
      { parentId: 'root', name: 'a.txt', createdBy: 'user-1' },
      { id: 'file-1', storageKey: 'files/file-1/a.txt' },
    );
    expect(file).toEqual({
      kind: 'file',
      status: 'pending',
      id: 'file-1',
      parentId: 'root',
      name: 'a.txt',
      createdBy: 'user-1',
      storageKey: 'files/file-1/a.txt',
    });
  });
});

describe('markUploaded', () => {
  it('turns a PendingFile into a ReadyFile carrying size/contentType', () => {
    const pending: PendingFile = {
      kind: 'file',
      status: 'pending',
      id: 'file-1',
      parentId: 'root',
      name: 'a.txt',
      createdBy: 'user-1',
      storageKey: 'files/file-1/a.txt',
    };

    const ready = markUploaded(pending, { size: 123, contentType: 'text/plain' });

    expect(ready).toEqual<ReadyFile>({
      kind: 'file',
      status: 'ready',
      id: 'file-1',
      parentId: 'root',
      name: 'a.txt',
      createdBy: 'user-1',
      storageKey: 'files/file-1/a.txt',
      size: 123,
      contentType: 'text/plain',
    });
  });
});

describe('relocateFolder', () => {
  const folder: Folder = {
    kind: 'folder',
    id: 'folder-1',
    parentId: 'root',
    name: 'docs',
    createdBy: 'user-1',
  };

  it('applies a valid rename/move', () => {
    const res = relocateFolder(folder, { parentId: 'other', name: 'renamed' }, { ancestorIds: [] });
    if (!res.ok) throw new Error('unreachable');
    expect(res.value).toEqual({ ...folder, parentId: 'other', name: 'renamed' });
  });

  it('rejects moving a folder into itself', () => {
    const res = relocateFolder(folder, { parentId: folder.id, name: 'docs' }, { ancestorIds: [] });
    expect(res).toEqual({ ok: false, error: { type: 'cyclic-move' } });
  });

  it('rejects moving a folder into its own descendant', () => {
    const res = relocateFolder(
      folder,
      { parentId: 'grandchild', name: 'docs' },
      { ancestorIds: ['some-ancestor', folder.id, 'root'] },
    );
    expect(res).toEqual({ ok: false, error: { type: 'cyclic-move' } });
  });
});

describe('relocateFile', () => {
  it('applies the target unconditionally and preserves status', () => {
    const pending: PendingFile = {
      kind: 'file',
      status: 'pending',
      id: 'file-1',
      parentId: 'root',
      name: 'a.txt',
      createdBy: 'user-1',
      storageKey: 'files/file-1/a.txt',
    };
    const next = relocateFile(pending, { parentId: 'other', name: 'b.txt' });
    expect(next).toEqual({ ...pending, parentId: 'other', name: 'b.txt' });
  });
});
