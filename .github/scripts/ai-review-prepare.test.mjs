// 本物の git リポジトリで、AI レビューに読ませるものが用意され、PR が書いた指示や設定が効く場所に置かれないことを確かめる。
// 実行: node --test .github/scripts/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('ai-review-prepare.sh', import.meta.url));
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);

const root = mkdtempSync(join(tmpdir(), 'ai-review-prepare-'));
after(() => rmSync(root, { recursive: true }));

test('作業場所には main の規約と設定だけを残し、PR のファイルは pr-head に置く', () => {
  const { read, has } = prepare({
    main: {
      'CLAUDE.md': 'main',
      '.claude/settings.json': 'main',
      '.mcp.json': 'main',
      'apps/a/CLAUDE.md': 'main',
      'apps/a/x.ts': 'old\n',
      'package.json': '{}',
    },
    pr: {
      'CLAUDE.md': 'pr',
      '.claude/settings.json': 'pr',
      '.mcp.json': 'pr',
      'apps/a/CLAUDE.md': 'pr',
      'apps/a/x.ts': 'new\n',
    },
  });

  for (const path of ['CLAUDE.md', '.claude/settings.json', '.mcp.json', 'apps/a/CLAUDE.md']) {
    assert.equal(read(path), 'main', path);
  }
  assert.equal(has('apps/a/x.ts'), false);
  assert.equal(has('package.json'), false);
  assert.equal(read('pr-head/apps/a/x.ts'), 'new\n');
});

test('PR の指示のファイルは、読み込まれない名前に変える', () => {
  const { read, files } = prepare({
    pr: {
      'CLAUDE.md': 'root',
      'apps/a/CLAUDE.md': 'nested',
      'apps/a/CLAUDE.local.md': 'local',
      'apps/a/AGENTS.md': 'agents',
      'apps/a/.claude/skills/s/SKILL.md': 'skill',
      '.claude/rules/CLAUDE.md': 'rule',
    },
  });

  assert.equal(read('pr-head/CLAUDE.md.txt'), 'root');
  assert.equal(read('pr-head/apps/a/CLAUDE.md.txt'), 'nested');
  assert.equal(read('pr-head/apps/a/CLAUDE.local.md.txt'), 'local');
  assert.equal(read('pr-head/apps/a/AGENTS.md.txt'), 'agents');
  assert.equal(read('pr-head/apps/a/dot-claude/skills/s/SKILL.md'), 'skill');
  assert.equal(read('pr-head/dot-claude/rules/CLAUDE.md.txt'), 'rule');
  const left = files('pr-head').filter((path) =>
    /(^|\/)(\.claude|CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md)(\/|$)/u.test(path),
  );
  assert.deepEqual(left, []);
});

test('名前を変えた先のファイルを PR が置いていれば、失敗する', () => {
  assert.throws(() => prepare({ pr: { 'CLAUDE.md': 'a', 'CLAUDE.md.txt': 'b' } }));
  assert.throws(() => prepare({ pr: { '.claude/a': 'a', 'dot-claude/b': 'b' } }));
});

test('PR のシンボリックリンクは、ただのファイルとして置く', () => {
  const { dir } = prepare({ pr: {}, links: { 'apps/link': '/etc/passwd' } });
  const path = join(dir, 'pr-head/apps/link');
  assert.equal(lstatSync(path).isSymbolicLink(), false);
  assert.equal(readFileSync(path, 'utf8'), '/etc/passwd');
});

test('差分は元のパスで書き出し、自動生成のファイルは省く', () => {
  const { read } = prepare({
    main: { 'CLAUDE.md': 'a\n' },
    pr: { 'CLAUDE.md': 'b\n', 'pnpm-lock.yaml': 'x\n' },
  });
  assert.match(read('.ai-review/part-01.diff'), /^diff --git a\/CLAUDE\.md b\/CLAUDE\.md$/mu);
  assert.doesNotMatch(read('.ai-review/part-01.diff'), /pnpm-lock/u);
  assert.deepEqual(read('.ai-review/index.txt').trim().split('\n'), [
    'part-01.diff +1 -1 CLAUDE.md',
    '省略（自動生成） +1 -0 pnpm-lock.yaml',
  ]);
});

test('main が先に進んでいても、PR の変更だけを差分にする', () => {
  const { read } = prepare({ pr: { 'a.ts': 'a\n' }, mainLater: { 'b.ts': 'b\n' } });
  assert.equal(read('.ai-review/index.txt'), 'part-01.diff +1 -0 a.ts\n');
});

test('画像は変更前と変更後の実在するパスを挙げ、ほかのバイナリは別に控える', () => {
  const { read, has } = prepare({
    main: { 'a.png': BINARY, 'gone.png': BINARY },
    pr: {
      'a.png': Buffer.concat([BINARY, BINARY]),
      '.claude/new.png': BINARY,
      'font.woff': BINARY,
    },
    removed: ['gone.png'],
  });
  const images = read('.ai-review/images.txt').trim().split('\n');
  assert.deepEqual(images.toSorted(), [
    '.ai-review/before/a.png',
    '.ai-review/before/gone.png',
    'pr-head/a.png',
    'pr-head/dot-claude/new.png',
  ]);
  for (const path of images) assert.equal(has(path), true, path);
  assert.equal(read('.ai-review/binaries.txt'), 'font.woff\n');
});

/** main を取り出した作業場所で準備のスクリプトを流し、結果を読む関数を返す。 */
function prepare({ main = {}, pr, links = {}, removed = [], mainLater = {} }) {
  const dir = mkdtempSync(join(root, 'case-'));
  const git = (...args) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
    return git('rev-parse', 'HEAD');
  };

  git('init', '-q', '-b', 'main');
  write({ 'README.md': 'x\n', ...main });
  const base = commit();

  write(pr);
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(target, join(dir, path));
  }
  for (const path of removed) rmSync(join(dir, path));
  const head = commit();

  git('checkout', '-q', '--detach', base);
  if (Object.keys(mainLater).length > 0) {
    write(mainLater);
    commit();
  }
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  execFileSync(SCRIPT, {
    cwd: dir,
    stdio: 'pipe',
    env: { ...process.env, HEAD_SHA: head, BASE: 'main' },
  });
  return {
    dir,
    read: (path) => readFileSync(join(dir, path), 'utf8'),
    has: (path) => existsSync(join(dir, path)),
    files: (path) => readdirSync(join(dir, path), { recursive: true }),
  };
}
