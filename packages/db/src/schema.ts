import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Aurora DSQL は `CREATE TYPE ... AS ENUM` をサポートしないため pgEnum は使わず、
// text + CHECK 制約で表現する。値のリストはここを単一の定義源とし、backend の
// zod スキーマ等からも再利用する。
export const taskStatusValues = ['todo', 'in_progress', 'done'] as const;
export const taskPriorityValues = ['low', 'medium', 'high'] as const;
export const userRoleValues = ['member', 'admin'] as const;
export const fileNodeKindValues = ['file', 'folder'] as const;
export const fileNodeStatusValues = ['pending', 'ready'] as const;

/** CHECK 制約用の `'a', 'b', 'c'` リテラル列を組み立てる（内部定数のみを渡すこと）。 */
const literalList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * 楽観ロック用のバージョン列。**このリポの全テーブルに必須**（新しいテーブルにも必ず入れる）。
 * 更新時に `version = version + 1` で進め、WHERE version = <読み取り時の値> と一致した行だけを
 * 更新することで、間に別の更新が挟まった競合（lost update）を検出する。
 *
 * DB のデフォルトは付けず `notNull()` だけにする。初期値（1）や増分はアプリが決める
 * （値の決定を DB に散らさず、ゆくゆくのドメイン層へ素直に寄せるため）。
 * テーブル作成時に必ず入れるのは、後から足すと高くつくため。Aurora DSQL は NOT NULL 列を後付けできず
 * （ALTER TABLE ADD COLUMN に NOT NULL 不可・ALTER COLUMN ... SET NOT NULL も不可）、新しいテーブルへ
 * 全行をコピーして差し替えることになる。
 */
const versionColumn = () => integer('version').notNull();

// このリポの方針: **列の値が何であるべきかは DB のデフォルトではなくアプリが決める**。
// そのため業務的な既定値（status='todo' 等）や version/監査タイムスタンプに `.default()` を付けず、
// 制約（nullability・CHECK・unique）だけを DB に持たせる。id だけは surrogate key 生成の保険として
// defaultRandom を残すが、insert 時はアプリも uuid を明示する（ゆくゆくのドメイン層へ寄せやすくする）。
export const tasksTable = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status', { enum: taskStatusValues }).notNull(),
    priority: text('priority', { enum: taskPriorityValues }).notNull(),
    dueDate: timestamp('due_date'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    version: versionColumn(),
  },
  (table) => [
    check('tasks_status_check', sql`${table.status} in (${literalList(taskStatusValues)})`),
    check('tasks_priority_check', sql`${table.priority} in (${literalList(taskPriorityValues)})`),
  ],
);

export type Task = typeof tasksTable.$inferSelect;
export type NewTask = typeof tasksTable.$inferInsert;

export const taskCommentsTable = pgTable(
  'task_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // コメントの数に上限は無いが、タスクと一緒に消すために CASCADE にする。DSQL の 1 トランザクションの上限
    // （3,000 行）を超えるタスクは削除に失敗する（docs/adr/0021-foreign-keys.md）。
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasksTable.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    version: versionColumn(),
  },
  (table) => [
    // id を含むので重複は起きない。タスクごとに投稿順で読むための索引として置く。
    unique('task_comments_task_id_created_at_id_unique').on(
      table.taskId,
      table.createdAt,
      table.id,
    ),
  ],
);

export type TaskComment = typeof taskCommentsTable.$inferSelect;
export type NewTaskComment = typeof taskCommentsTable.$inferInsert;

export const usersTable = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // OIDC の sub。session.userSub と突き合わせるドメイン User の結合キー。1 ユーザー 1 行に
    // するため unique。email は IdP（Cognito / session）を単一の真実の源とし、DB には持たない。
    userSub: text('user_sub').notNull().unique(),
    role: text('role', { enum: userRoleValues }).notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    version: versionColumn(),
  },
  (table) => [check('users_role_check', sql`${table.role} in (${literalList(userRoleValues)})`)],
);

export type User = typeof usersTable.$inferSelect;
export type NewUser = typeof usersTable.$inferInsert;

/**
 * ルート行の固定 uuid。file_nodes のツリーは `parent_id` を NOT NULL にするため、ルートも
 * 実体行として持つ（docs/adr/0007-file-tree-parent-id.md）。マイグレーションでこの値のまま
 * `parent_id` が自分自身を指す 1 行を INSERT する（DDL の次の文として）。
 * `apps/backend/src/entities/file-node.ts` の同名定数と値を必ず揃える（package は app を
 * import できないため複製になる。既知の負債）。
 */
export const ROOT_FILE_NODE_ID = '00000000-0000-0000-0000-000000000000';

// file / folder を 1 テーブルに収める代償として storageKey/size/contentType が nullable になる。
// `check` が kind・status との整合な組み合わせだけに絞る（folder は必ず ready かつ 3 列とも null。
// file は pending なら storageKey のみ必須、ready なら 3 列とも必須）。この nullable をアプリへ
// 漏らさないのは repo の責務（docs/specs/file-storage.md「ドメインの直和」）。
export const fileNodesTable = pgTable(
  'file_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // 親フォルダの id。ルート行は自分自身を指す。CASCADE にしないのは、削除の件数・深さの上限と、消す S3 の
    // キーの収集をアプリに残すため（docs/adr/0021-foreign-keys.md）。
    parentId: uuid('parent_id')
      .notNull()
      .references((): AnyPgColumn => fileNodesTable.id),
    name: text('name').notNull(),
    kind: text('kind', { enum: fileNodeKindValues }).notNull(),
    status: text('status', { enum: fileNodeStatusValues }).notNull(),
    storageKey: text('storage_key'),
    // multipart 対応（将来）と桁数の両方を見越して bigint にする（integer は約 2.1GB が上限）。
    size: bigint('size', { mode: 'number' }),
    contentType: text('content_type'),
    // null はルート行だけ（下の check）。マイグレーションで入れる時点では users が空で、指せる行が無い。
    createdBy: uuid('created_by').references(() => usersTable.id),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    version: versionColumn(),
  },
  (table) => [
    // 同一フォルダ内の名前一意（file と folder を跨いで効く。この一意制約の索引が
    // `WHERE parent_id = $1` の走査にも効くので parent_id 単独の索引は足さない）。
    unique('file_nodes_parent_id_name_unique').on(table.parentId, table.name),
    check(
      'file_nodes_created_by_check',
      sql`(${table.id} = ${sql.raw(`'${ROOT_FILE_NODE_ID}'`)}) = (${table.createdBy} IS NULL)`,
    ),
    check('file_nodes_kind_check', sql`${table.kind} in (${literalList(fileNodeKindValues)})`),
    check(
      'file_nodes_status_check',
      sql`${table.status} in (${literalList(fileNodeStatusValues)})`,
    ),
    check(
      'file_nodes_kind_status_columns_check',
      sql`(
        (${table.kind} = 'folder' AND ${table.status} = 'ready'
          AND ${table.storageKey} IS NULL AND ${table.size} IS NULL AND ${table.contentType} IS NULL)
        OR (${table.kind} = 'file' AND ${table.status} = 'pending'
          AND ${table.storageKey} IS NOT NULL AND ${table.size} IS NULL AND ${table.contentType} IS NULL)
        OR (${table.kind} = 'file' AND ${table.status} = 'ready'
          AND ${table.storageKey} IS NOT NULL AND ${table.size} IS NOT NULL AND ${table.contentType} IS NOT NULL)
      )`,
    ),
  ],
);

export type FileNodeRow = typeof fileNodesTable.$inferSelect;
export type NewFileNodeRow = typeof fileNodesTable.$inferInsert;
