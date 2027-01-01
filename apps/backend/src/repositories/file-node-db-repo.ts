import { db } from '@icasu/db/client';
import { type FileNodeRow, fileNodesTable } from '@icasu/db/schema';
import { type Result, err, ok } from '@icasu/simple-result';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  type FileNode,
  type Folder,
  type PendingFile,
  ROOT_FILE_NODE_ID,
} from '../entities/file-node.ts';
import { fileNodeLimits } from './file-node-limits.ts';
import {
  INITIAL_VERSION,
  incrementVersion,
  isDataConflictError,
  isDeadlockError,
  isForeignKeyViolationError,
  isUniqueViolationError,
  nullOnDataConflict,
  type Persisted,
  retryOnTransientAbort,
} from './shared/index.ts';

/**
 * DSQL の OCC abort・Postgres のデッドロック・unique 制約違反・外部キー違反は、どれも呼び出し側からは「割り込まれた」と同じ扱いにする。
 * 外部キー違反は親子の参照を想定している。作成者の側は、users を消す機能が無いので起きない。
 */
function isConflictError(cause: unknown): boolean {
  return (
    isDataConflictError(cause) ||
    isDeadlockError(cause) ||
    isUniqueViolationError(cause) ||
    isForeignKeyViolationError(cause)
  );
}

// DB 行 → ドメイン直和の parse をここで 1 回だけ払い、それより内側（ドメイン・ワイヤ）には
// nullable を出さない（docs/specs/file-storage.md「ドメインの直和」）。write はドメインの直和から
// fileNodeToRow で行を組む。read（一覧・検索）はこの repo を経由しない（mini-CQRS。ルートが
// drizzle 直書きで status='ready' の行だけを扱う）。

/**
 * DB 行を直和へ parse する。`check` 制約（packages/db/src/schema.ts）が既に不整合な組み合わせを
 * 排除しているため `err` は実質到達しないが、DB は外部境界なので throw せず Result で返す
 * （.claude/rules/result-type.md の「プログラマのバグ」枠ではない）。呼び出し側（ルート）は 500 に倒す。
 */
export function rowToFileNode(
  row: FileNodeRow,
): Result<FileNode, { type: 'inconsistent-row'; id: string }> {
  const inconsistent = () => err({ type: 'inconsistent-row' as const, id: row.id });
  if (row.createdBy === null) return inconsistent();
  const base = { id: row.id, parentId: row.parentId, name: row.name, createdBy: row.createdBy };

  if (row.kind === 'folder') {
    if (
      row.status !== 'ready' ||
      row.storageKey !== null ||
      row.size !== null ||
      row.contentType !== null
    ) {
      return inconsistent();
    }
    return ok({ ...base, kind: 'folder' });
  }

  if (row.status === 'pending') {
    if (row.storageKey === null || row.size !== null || row.contentType !== null) {
      return inconsistent();
    }
    return ok({ ...base, kind: 'file', status: 'pending', storageKey: row.storageKey });
  }

  if (row.storageKey === null || row.size === null || row.contentType === null) {
    return inconsistent();
  }
  return ok({
    ...base,
    kind: 'file',
    status: 'ready',
    storageKey: row.storageKey,
    size: row.size,
    contentType: row.contentType,
  });
}

/** ドメイン直和 → DB の縮退表現（folder は 3 列 null、file は kind/status で決まる）へ写す。 */
function fileNodeToRow(node: FileNode) {
  const base = {
    id: node.id,
    parentId: node.parentId,
    name: node.name,
    createdBy: node.createdBy,
    kind: node.kind,
  };
  if (node.kind === 'folder') {
    return { ...base, status: 'ready' as const, storageKey: null, size: null, contentType: null };
  }
  if (node.status === 'pending') {
    return {
      ...base,
      status: 'pending' as const,
      storageKey: node.storageKey,
      size: null,
      contentType: null,
    };
  }
  return {
    ...base,
    status: 'ready' as const,
    storageKey: node.storageKey,
    size: node.size,
    contentType: node.contentType,
  };
}

/** ルート行には null を返す（作成者の無いシステム行で、読み書きの対象になる FileNode ではない）。 */
export async function findFileNode(
  id: string,
): Promise<Result<Persisted<FileNode> | null, { type: 'inconsistent-row'; id: string }>> {
  if (id === ROOT_FILE_NODE_ID) return ok(null);
  const [row] = await retryOnTransientAbort(() =>
    db.select().from(fileNodesTable).where(eq(fileNodesTable.id, id)),
  );
  if (!row) return ok(null);
  return toPersistedFileNode(row);
}

/** アップロード開始（POST /files）の再利用判定に使う。同一 (parentId, name) の行を探す。 */
export async function findFileNodeByParentAndName(
  parentId: string,
  name: string,
): Promise<Result<Persisted<FileNode> | null, { type: 'inconsistent-row'; id: string }>> {
  const [row] = await retryOnTransientAbort(() =>
    db
      .select()
      .from(fileNodesTable)
      .where(and(eq(fileNodesTable.parentId, parentId), eq(fileNodesTable.name, name))),
  );
  if (!row) return ok(null);
  return toPersistedFileNode(row);
}

/** parentId が実在する ready な folder かどうかを確認する（書き込み系の親検証専用）。 */
export async function findParentFolder(parentId: string): Promise<{ id: string } | null> {
  const [row] = await retryOnTransientAbort(() =>
    db
      .select({ id: fileNodesTable.id })
      .from(fileNodesTable)
      .where(
        and(
          eq(fileNodesTable.id, parentId),
          eq(fileNodesTable.kind, 'folder'),
          eq(fileNodesTable.status, 'ready'),
        ),
      ),
  );
  return row ?? null;
}

/**
 * 新規行を追加する。同時の書き込みと競合するか、実在確認の後に親が消えていたら null を返す（呼び出し側は
 * 409 に倒す。CAS ミスと区別しない）。
 *
 * 親フォルダ行の版も増分する。孤児行は外部キーが防ぎ、新しい行は循環を作らないので、不変条件を守るためには
 * 要らない。やめれば同じフォルダへの同時の作成が競合しなくなるが、競合の起き方が変わるので、別に決めるまで残す
 * （docs/adr/0021-foreign-keys.md「検討した代案」）。
 */
export async function addFileNode<T extends FileNode>(node: T): Promise<Persisted<T> | null> {
  const now = new Date();
  try {
    return await retryOnTransientAbort(() =>
      db.transaction(async (tx) => {
        const [created] = await tx
          .insert(fileNodesTable)
          .values({
            ...fileNodeToRow(node),
            version: INITIAL_VERSION,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        // insert が行を返さないのは不変条件違反（到達しない）。回復させず throw。
        if (!created) {
          throw new Error(`failed to insert file node: ${node.id}`);
        }
        await tx
          .update(fileNodesTable)
          .set({ version: incrementVersion(fileNodesTable) })
          .where(eq(fileNodesTable.id, node.parentId));
        return {
          value: node,
          version: created.version,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        };
      }),
    );
  } catch (cause) {
    if (isConflictError(cause)) return null;
    throw cause;
  }
}

/**
 * 既存の pending 行の storageKey を差し替えて再利用する（アップロード再開の手当て）。
 * CAS は不要（先に来た方を勝たせる）だが、`kind='file' AND status='pending'` を述語に含める
 * ことで check-and-act を 1 文に畳む —— これが無いと、呼び出し側（ルート）の pending 判定と
 * この UPDATE の間に別クライアントの③が行を ready 化した場合、アップロード済み実体の
 * storageKey を無条件に上書きしてしまう（参照喪失というデータ損失）。0 行なら「割り込まれた」
 * ので null を返し、呼び出し側は 409 に倒す。版は必ず増分する —— 増分しないと、旧チケットを
 * 持つクライアントの確定（③）が新しい storageKey に対して成立してしまう。
 */
export async function reuseUploadTarget(
  id: string,
  { storageKey }: { storageKey: string },
): Promise<Persisted<PendingFile> | null> {
  const now = new Date();
  const rows = await nullOnDataConflict(() =>
    db
      .update(fileNodesTable)
      .set({ storageKey, updatedAt: now, version: incrementVersion(fileNodesTable) })
      .where(
        and(
          eq(fileNodesTable.id, id),
          eq(fileNodesTable.kind, 'file'),
          eq(fileNodesTable.status, 'pending'),
        ),
      )
      .returning(),
  );
  const updated = rows?.[0];
  if (!updated) {
    return null;
  }
  const parsed = rowToFileNode(updated);
  if (!parsed.ok || parsed.value.kind !== 'file' || parsed.value.status !== 'pending') {
    throw new Error(`inconsistent row after reusing upload target: ${id}`);
  }
  return {
    value: parsed.value,
    version: updated.version,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
  };
}

/**
 * 次の状態を CAS で永続化する（リネーム・移動・アップロード確定の共通経路）。`previousParentId`
 * と `node.parentId` が異なるときが移動。CAS ミス・競合による中断・移動先の親が実在確認の後に消えていた
 * こと・フォルダの移動先がその後の変更で自分の子孫になったか、深さの上限を超えたことは区別せず、どれも
 * null で返す（呼び出し側はどれも 409 に倒す）。
 *
 * 移動では、移動先の親フォルダ行の版も増分する。作成と同じ理由で残している（`addFileNode`）。
 */
export async function saveFileNode<T extends FileNode>(
  node: T,
  expectedVersion: number,
  { previousParentId }: { previousParentId: string },
): Promise<Persisted<T> | null> {
  const { id: _id, createdBy: _createdBy, ...fields } = fileNodeToRow(node);
  const now = new Date();
  try {
    return await retryOnTransientAbort(() =>
      db.transaction(async (tx) => {
        const isMove = node.parentId !== previousParentId;
        if (node.kind === 'folder' && isMove && !(await lockPathOutsideFolder(tx, node))) {
          return null;
        }

        const [saved] = await tx
          .update(fileNodesTable)
          .set({ ...fields, updatedAt: now, version: incrementVersion(fileNodesTable) })
          .where(
            and(
              eq(fileNodesTable.id, node.id),
              eq(fileNodesTable.version, expectedVersion),
              // 移動かどうかの判断が古い読み取りに基づくと、循環を確かめずに移動してしまう。
              eq(fileNodesTable.parentId, previousParentId),
            ),
          )
          .returning();
        if (!saved) return null;

        if (isMove) {
          await tx
            .update(fileNodesTable)
            .set({ version: incrementVersion(fileNodesTable) })
            .where(eq(fileNodesTable.id, node.parentId));
        }
        return {
          value: node,
          version: saved.version,
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
        };
      }),
    );
  } catch (cause) {
    if (isConflictError(cause)) return null;
    throw cause;
  }
}

/**
 * 移動先からルートまでを深さの上限内で辿れ、その経路に移動するフォルダ自身が無いことを確かめ、その経路をコミットまで固定する
 * （docs/specs/file-storage.md「並行制御」）。ルートがトランザクションの前に行う判定だけでは、その後に
 * コミットされた移動を見落とす。
 */
async function lockPathOutsideFolder(tx: Transaction, folder: Folder): Promise<boolean> {
  const ancestorIds = await collectAncestorIds(folder.parentId, (id) =>
    selectParentId(tx, id).for('key share'),
  );
  return ancestorIds.ok && !ancestorIds.value.includes(folder.id);
}

/**
 * expectedVersion が一致するときだけ 1 行を削除する。アップロード確定（③）で HeadObject が
 * 空を返した（＝② が失敗した）ときの後始末専用 —— 版が不一致なら「割り込まれていた」ので
 * 行を残したまま呼び出し側が 409 にする。
 */
export async function removeFileNodeIfVersionMatches(
  id: string,
  expectedVersion: number,
): Promise<boolean> {
  const rows = await nullOnDataConflict(() =>
    db
      .delete(fileNodesTable)
      .where(and(eq(fileNodesTable.id, id), eq(fileNodesTable.version, expectedVersion)))
      .returning(),
  );
  return rows?.[0] != null;
}

export type FileNodeSubtree = {
  ids: string[];
  storageKeys: string[];
  // 監査ログ（file.deleted の detail）用。行を消した後では名前を引けなくなるため、
  // 削除と同じトランザクションで読み取っておく（ADR 0008）。
  name: string;
  parentId: string;
};
export type RemoveSubtreeError =
  | { type: 'too-large'; count: number }
  | { type: 'too-deep' }
  | { type: 'conflict' };

/**
 * id を根とするサブツリー（自身＋子孫）を再帰 CTE で集めて削除する。件数（自身込み）が上限を
 * 超えたら `too-large`、深さが上限を超えたら `too-deep` を返す。どちらも 1 行も消さない
 * （呼び出し側は 400）。収集から削除までの間に対象サブツリーへ行が足されたら、外部キーが削除を拒むので
 * `conflict` を返す。子孫は 1 文で消す（外部キーの確認は文の終わりなので、親子の順を気にせずに済む）。
 * file には子孫が無いので単独行の削除として自然に動く。S3 の実体削除はここでは行わない
 * （返した storageKeys を使って呼び出し側が object-storage を呼ぶ）。
 */
export async function removeFileNodeSubtree(
  id: string,
): Promise<Result<FileNodeSubtree | null, RemoveSubtreeError>> {
  try {
    return await retryOnTransientAbort(() =>
      db.transaction(async (tx) => {
        const [root] = await tx
          .select({ name: fileNodesTable.name, parentId: fileNodesTable.parentId })
          .from(fileNodesTable)
          .where(eq(fileNodesTable.id, id));
        if (!root) {
          return ok(null);
        }

        // 上限より 1 段深くまで展開し、その段に行があれば「展開しきる前に打ち切られた」と判定する。
        // 上限ちょうどで止めると、木を辿り終えたのか途中で切れたのかを区別できず、サブツリーの
        // 一部だけを消して成功を返してしまう（親を失った到達不能な行が残り、誰も気づけない）。
        const subtree = await tx.execute(sql`
        WITH RECURSIVE subtree AS (
          SELECT id, storage_key, 0 AS depth FROM file_nodes WHERE id = ${id}
          UNION ALL
          SELECT f.id, f.storage_key, s.depth + 1
          FROM file_nodes f
          INNER JOIN subtree s ON f.parent_id = s.id
          WHERE s.depth < ${fileNodeLimits.subtreeDepth + 1}
        )
        SELECT id, storage_key, depth FROM subtree
      `);
        const rows = subtreeRowsSchema.parse(subtree.rows);
        if (rows.some((row) => row.depth > fileNodeLimits.subtreeDepth)) {
          return err({ type: 'too-deep' as const });
        }
        if (rows.length > fileNodeLimits.subtreeSize) {
          return err({ type: 'too-large' as const, count: rows.length });
        }

        const ids = rows.map((row) => row.id);
        const storageKeys = rows
          .map((row) => row.storage_key)
          .filter((key): key is string => key !== null);

        await tx.delete(fileNodesTable).where(inArray(fileNodesTable.id, ids));
        return ok({ ids, storageKeys, name: root.name, parentId: root.parentId });
      }),
    );
  } catch (cause) {
    if (isConflictError(cause)) return err({ type: 'conflict' });
    throw cause;
  }
}

export type FindAncestorIdsError = { type: 'max-depth-exceeded' };

/**
 * parentId 自身は含めず、その親から辿った祖先の id 列（ルート行まで）を返す。フォルダの循環判定と、作成時の
 * 深さの確認に使う（ドメインは DB を触らないため、辿るのはこのルート層寄りの repo の仕事。ADR 0007）。
 */
export function findAncestorIds(parentId: string): Promise<Result<string[], FindAncestorIdsError>> {
  return collectAncestorIds(parentId, (id) => retryOnTransientAbort(() => selectParentId(db, id)));
}

/** 深さに上限を設けて有界にする。超えたときの応答は、確認の段階なら 400、移動のトランザクションの中なら 409。 */
async function collectAncestorIds(
  parentId: string,
  readParentId: (id: string) => PromiseLike<{ parentId: string }[]>,
): Promise<Result<string[], FindAncestorIdsError>> {
  const ids: string[] = [];
  let currentId = parentId;
  // 次に辿る id は直前の行の parent_id に依存するため、この for は定義上逐次実行が正しく
  // 並列化できない（migration runner の逐次適用と同型の理由）。
  for (let depth = 0; depth < fileNodeLimits.ancestorDepth; depth++) {
    // ルート行は動かず、名前も変わらないので、読む必要も固定する必要も無い。
    if (currentId === ROOT_FILE_NODE_ID) {
      return ok(ids);
    }
    // oxlint-disable-next-line no-await-in-loop
    const [row] = await readParentId(currentId);
    if (!row) {
      return ok(ids);
    }
    ids.push(row.parentId);
    currentId = row.parentId;
  }
  return err({ type: 'max-depth-exceeded' });
}

/** 行を固定する読み取りにも使うので、主キーの等値で 1 行ずつ読む（docs/specs/file-storage.md「並行制御」）。 */
function selectParentId(executor: typeof db | Transaction, id: string) {
  return executor
    .select({ parentId: fileNodesTable.parentId })
    .from(fileNodesTable)
    .where(eq(fileNodesTable.id, id));
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function toPersistedFileNode(
  row: FileNodeRow,
): Result<Persisted<FileNode> | null, { type: 'inconsistent-row'; id: string }> {
  const parsed = rowToFileNode(row);
  if (!parsed.ok) return parsed;
  return ok({
    value: parsed.value,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

// db.execute は drizzle の型変換を通らないため、行の形をここで検証する。列は上の SQL が選んで
// いるので、合わなければクエリと定義のずれ（バグ）として parse の throw に任せる。depth は integer
// なので pg ドライバでも number に来るが、文字列で来ても比較を誤らないよう数値へ寄せる。
const subtreeRowsSchema = z.array(
  z.object({ id: z.string(), storage_key: z.string().nullable(), depth: z.coerce.number() }),
);
