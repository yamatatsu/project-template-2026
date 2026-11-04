import { describe, expect, it } from 'vite-plus/test';

import type { FileNodeResponse, FileNodeSearchHit } from '@/entities/file-node';

import {
  buildChildWidgetId,
  isPreviewableExtension,
  toFmEntity,
  toFmSearchEntity,
} from './mapping';

describe('buildChildWidgetId', () => {
  it('appends to root without doubling the slash', () => {
    expect(buildChildWidgetId('/', 'docs')).toBe('/docs');
  });

  it('appends to a nested path', () => {
    expect(buildChildWidgetId('/docs', 'nested')).toBe('/docs/nested');
  });
});

describe('toFmEntity', () => {
  it('maps a folder row', () => {
    const node = {
      id: 'uuid-1',
      parentId: 'root',
      name: 'docs',
      createdBy: 'user-1',
      kind: 'folder',
      meta: {
        version: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    } as FileNodeResponse;

    const entity = toFmEntity(node, '/');

    expect(entity).toMatchObject({
      id: '/docs',
      uuid: 'uuid-1',
      version: 3,
      name: 'docs',
      type: 'folder',
      size: undefined,
      lazy: true,
    });
    expect(entity.date).toEqual(new Date('2026-01-02T00:00:00.000Z'));
  });

  it('maps a file row nested under an already-open folder', () => {
    const node = {
      id: 'uuid-2',
      parentId: 'uuid-1',
      name: 'a.txt',
      createdBy: 'user-1',
      kind: 'file',
      size: 42,
      contentType: 'text/plain',
      meta: {
        version: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    } as FileNodeResponse;

    const entity = toFmEntity(node, '/docs');

    expect(entity).toMatchObject({
      id: '/docs/a.txt',
      uuid: 'uuid-2',
      version: 1,
      type: 'file',
      size: 42,
      lazy: false,
    });
  });
});

describe('toFmSearchEntity', () => {
  it('uses the server-built path as the widget id', () => {
    const hit = {
      id: 'uuid-3',
      parentId: 'uuid-1',
      name: 'target.txt',
      createdBy: 'user-1',
      kind: 'file',
      size: 5,
      contentType: 'text/plain',
      path: '/A/B/target.txt',
      meta: {
        version: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    } as FileNodeSearchHit;

    expect(toFmSearchEntity(hit)).toMatchObject({
      id: '/A/B/target.txt',
      uuid: 'uuid-3',
      type: 'file',
    });
  });
});

describe('isPreviewableExtension', () => {
  it('accepts common raster image extensions case-insensitively', () => {
    expect(isPreviewableExtension('png')).toBe(true);
    expect(isPreviewableExtension('JPG')).toBe(true);
  });

  it('rejects non-image extensions', () => {
    expect(isPreviewableExtension('pdf')).toBe(false);
    expect(isPreviewableExtension('svg')).toBe(false);
  });
});
