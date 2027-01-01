import { zValidator } from '@hono/zod-validator';
import { db } from '@icasu/db/client';
import { fileNodesTable } from '@icasu/db/schema';
import { inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import { ROOT_FILE_NODE_ID } from '../entities/file-node.ts';
import { auth } from '../middleware/auth.ts';
import { retryOnTransientAbort } from '../repositories/retry.ts';
import { fileNodeSearchQuerySchema, toFileNodeSearchHit } from '../wire/file-node.ts';
import type { FileNodeSearchHit } from '../wire/file-node.ts';

/** 検索のパス組み立て（祖先を辿る再帰 CTE）の深さ上限。循環（本来あり得ない）に対する保険。 */
const MAX_SEARCH_DEPTH = 64;

// 名前でツリー全体を横断して探す（一覧が親直下しか返さないため、階層を降りずに深い場所の行へ
// 辿り着く唯一の手段）。ヒットはどこにあるかが分からないと使えないので、パスを添えて返す。
// 検索はサーバサイド（widget のクライアント側フィルタは遅延読み込みと併用すると壊れるため。
// ADR 0001）。名前の部分一致はフルスキャンになるが、データ量が小さい前提で許容する。
// ヒットのパスは祖先を辿る再帰 CTE で組み立てる（この endpoint だけの特例）。
export default new Hono().get(
  '/files/search',
  auth({ action: 'file:read' }),
  zValidator('query', fileNodeSearchQuerySchema),
  async (c) => {
    const { q } = c.req.valid('query');
    const pattern = `%${q}%`;

    // パスの組み立てだけを生 SQL（id/name/depth のみ。bigint 等の型変換を必要としない列だけを
    // 扱う）で行い、行本体は下で typed select（drizzle）から取り直す。db.execute は drizzle の
    // 型変換を通らないため、`f.*` を直接返すと size（bigint）が number ではなく文字列になり、
    // FileNodeResponse.size: number の契約が本番の pg ドライバで静かに破れる（PGlite では
    // 再現しない）。
    const pathsResult = await retryOnTransientAbort(() =>
      db.execute(sql`
      WITH RECURSIVE chain AS (
        SELECT id AS hit_id, id AS current_id, parent_id, name, 0 AS depth
        FROM file_nodes
        WHERE status = 'ready' AND id != ${ROOT_FILE_NODE_ID} AND name ILIKE ${pattern}
        UNION ALL
        SELECT c.hit_id, f.id, f.parent_id, f.name, c.depth + 1
        FROM file_nodes f
        INNER JOIN chain c ON f.id = c.parent_id
        WHERE c.current_id != ${ROOT_FILE_NODE_ID} AND c.depth < ${MAX_SEARCH_DEPTH}
      )
      SELECT hit_id AS "hitId", '/' || string_agg(name, '/' ORDER BY depth DESC) AS path
      FROM chain
      WHERE current_id != ${ROOT_FILE_NODE_ID}
      GROUP BY hit_id
    `),
    );
    const pathRows = pathRowsSchema.parse(pathsResult.rows);
    if (pathRows.length === 0) {
      return c.json([] satisfies FileNodeSearchHit[]);
    }

    const pathByHitId = new Map(pathRows.map((row) => [row.hitId, row.path]));
    const rows = await retryOnTransientAbort(() =>
      db
        .select()
        .from(fileNodesTable)
        .where(inArray(fileNodesTable.id, [...pathByHitId.keys()])),
    );

    const body: FileNodeSearchHit[] = rows
      .map((row) => toFileNodeSearchHit(row, pathByHitId.get(row.id) ?? ''))
      .sort((a, b) => a.path.localeCompare(b.path));
    return c.json(body);
  },
);

// db.execute の行は drizzle の型変換を通らないので形を検証する。列は上の SQL が選んでいるため、
// 合わなければクエリと定義のずれ（バグ）として parse の throw に任せる。
const pathRowsSchema = z.array(z.object({ hitId: z.string(), path: z.string() }));
