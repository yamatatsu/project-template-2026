// `.env.example` から、この worktree 用の `.env` を作る（`vp run local:env`）。
//
// worktree ごとに docker-compose のプロジェクト（＝コンテナとボリューム）は分かれるが、ホスト側のポートは
// 全 worktree で 1 つの名前空間を共有する。既定値のまま並べると後から起動した方が失敗するので、他の
// worktree の `.env` が使っているポートと、いま実際に使われているポートの両方を避けた組を選ぶ。
//
// 既存の `.env` は上書きしない（手で変えた値を黙って失わないため）。作り直すときは消してから流す。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

const PORT_KEYS = [
  'DB_PORT',
  'PORT',
  'DEV_PORT',
  'DYNAMODB_PORT',
  'OIDC_PORT',
  'S3_PORT',
  'PLAYWRIGHT_PORT',
] as const;
type PortKey = (typeof PORT_KEYS)[number];
type Ports = Record<PortKey, number>;

// 既定値の差が 100 の倍数のキーがある（PORT と DEV_PORT、S3_PORT と DYNAMODB_PORT）ので、離れた組どうしでは
// 別のキーが同じポートになりうる。その重なりは、pickPorts がキーを問わず使用中のポートを避けることで防ぐ。
const SLOT_STRIDE = 100;
const MAX_SLOTS = 50;

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const envPath = join(root, '.env');

if (existsSync(envPath)) {
  console.log(`${envPath} は既にあるので何もしない（作り直すときは消してから流す）。`);
  process.exit(0);
}

const example = readFileSync(join(root, '.env.example'), 'utf8');
const defaults = readPorts(example, '.env.example');
const ports = await pickPorts(defaults, portsUsedByOtherWorktrees());
if (!ports) {
  console.error(
    '空いているポートの組が見つからない。不要な worktree やコンテナを止めてから流し直す。',
  );
  process.exit(1);
}

writeFileSync(envPath, render(example, defaults, ports));
console.log(`${envPath} を作成した。`);
for (const key of PORT_KEYS) console.log(`  ${key}=${ports[key]}`);

async function pickPorts(base: Ports, reserved: Set<number>): Promise<Ports | undefined> {
  for (let slot = 0; slot < MAX_SLOTS; slot++) {
    const candidate = shift(base, slot * SLOT_STRIDE);
    const values = Object.values(candidate);
    if (values.some((port) => reserved.has(port))) continue;
    // 空いている組が見つかった時点で止めたいので、組ごとに順に調べる。
    // oxlint-disable-next-line no-await-in-loop
    if ((await Promise.all(values.map(isFree))).every(Boolean)) return candidate;
  }
  return undefined;
}

function portsUsedByOtherWorktrees(): Set<number> {
  const porcelain = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  const used = new Set<number>();
  for (const line of porcelain.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const path = line.slice('worktree '.length);
    const otherEnv = join(path, '.env');
    if (path === root || !existsSync(otherEnv)) continue;
    // 他の worktree の .env は古い雛形から作られていてキーが欠けうるので、見つかった分だけ避ける。
    for (const [key, port] of parseAssignments(readFileSync(otherEnv, 'utf8'))) {
      if (isPortKey(key)) used.add(port);
    }
  }
  return used;
}

/**
 * `.env.example` の行を書き換える。ポートの変数そのものに加え、接続先 URL に埋め込まれたポートも
 * 置き換える（Node の `--env-file` は `${VAR}` を展開しないので、URL 側は値で持つしかない）。
 */
function render(template: string, from: Ports, to: Ports): string {
  return template
    .split('\n')
    .map((line) => {
      if (line.startsWith('#') || !line.includes('=')) return line;
      const key = line.slice(0, line.indexOf('='));
      if (isPortKey(key)) return `${key}=${to[key]}`;
      // Cookie はポートを区別しないので、同じブラウザで複数の worktree を開くとセッションを上書きし合う。
      if (key === 'COOKIE_NAME' && to.DEV_PORT !== from.DEV_PORT)
        return `${key}=sid-${to.DEV_PORT}`;
      let replaced = line;
      for (const portKey of PORT_KEYS) {
        replaced = replaced.replaceAll(`localhost:${from[portKey]}`, `localhost:${to[portKey]}`);
      }
      return replaced;
    })
    .join('\n');
}

function readPorts(content: string, source: string): Ports {
  const found = parseAssignments(content);
  return buildPorts((key) => {
    const value = found.get(key);
    // 雛形（.env.example）にポートの変数が欠けているのは、このスクリプトとの不整合（回復させない）。
    if (value === undefined) throw new Error(`${source} に ${key} が無い`);
    return value;
  });
}

function parseAssignments(content: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const line of content.split('\n')) {
    const match = /^([A-Z0-9_]+)=(\d+)\s*$/.exec(line);
    if (match?.[1] && match[2]) found.set(match[1], Number(match[2]));
  }
  return found;
}

function shift(base: Ports, offset: number): Ports {
  return buildPorts((key) => base[key] + offset);
}

function buildPorts(valueOf: (key: PortKey) => number): Ports {
  return {
    DB_PORT: valueOf('DB_PORT'),
    PORT: valueOf('PORT'),
    DEV_PORT: valueOf('DEV_PORT'),
    DYNAMODB_PORT: valueOf('DYNAMODB_PORT'),
    OIDC_PORT: valueOf('OIDC_PORT'),
    S3_PORT: valueOf('S3_PORT'),
    PLAYWRIGHT_PORT: valueOf('PLAYWRIGHT_PORT'),
  };
}

function isPortKey(key: string): key is PortKey {
  return (PORT_KEYS as readonly string[]).includes(key);
}

/**
 * 0.0.0.0 と 127.0.0.1 の両方で bind を試す。macOS では 127.0.0.1 だけで待ち受けているプロセスが
 * いても 0.0.0.0 の bind は成功するため、片方だけでは使用中を見落とす。
 */
async function isFree(port: number): Promise<boolean> {
  return (await canListen(port, '0.0.0.0')) && (await canListen(port, '127.0.0.1'));
}

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}
