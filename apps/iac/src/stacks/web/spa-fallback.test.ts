import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

// CloudFront Functions のコードは handler をグローバルに宣言するだけで export できないので、
// デプロイするファイルをそのまま評価して取り出す。
const source = readFileSync(
  new URL('../../../cloudfront/spa-fallback.js', import.meta.url),
  'utf8',
);
const handler = runInNewContext(`${source}; handler`) as (event: { request: { uri: string } }) => {
  uri: string;
};

describe('spa-fallback', () => {
  it.each([
    ['ルート', '/'],
    ['拡張子なし', '/tasks'],
    ['拡張子なし（複数階層）', '/tasks/123/edit'],
    ['末尾が /', '/tasks/'],
    ['末尾が /（複数階層）', '/tasks/123/'],
  ])('%s（%s）は /index.html に書き換える', (_name, uri) => {
    expect(handler({ request: { uri } }).uri).toBe('/index.html');
  });

  it.each(['/index.html', '/assets/index-DvBCZJ75.js', '/assets/_app.files.lazy-BFXKI4Wl.js'])(
    '実ファイル（%s）はそのまま通す',
    (uri) => {
      expect(handler({ request: { uri } }).uri).toBe(uri);
    },
  );
});
