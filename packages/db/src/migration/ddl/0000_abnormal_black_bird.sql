-- drizzle-kit は外部キーを CREATE TABLE の後の ALTER TABLE ... ADD CONSTRAINT として生成するが、DSQL は NOT VALID の
-- 無い追加を受け付けない。CREATE TABLE の中へ移し、参照先のテーブルから順に作る。
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "users_user_sub_unique" UNIQUE("user_sub"),
	CONSTRAINT "users_role_check" CHECK ("users"."role" in ('member', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"status" text NOT NULL,
	"priority" text NOT NULL,
	"due_date" timestamp,
	"created_by" uuid NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" in ('todo', 'in_progress', 'done')),
	CONSTRAINT "tasks_priority_check" CHECK ("tasks"."priority" in ('low', 'medium', 'high')),
	CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE "task_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "task_comments_task_id_created_at_id_unique" UNIQUE("task_id","created_at","id"),
	CONSTRAINT "task_comments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "task_comments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE "file_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"storage_key" text,
	"size" bigint,
	"content_type" text,
	"created_by" uuid,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "file_nodes_parent_id_name_unique" UNIQUE("parent_id","name"),
	CONSTRAINT "file_nodes_created_by_check" CHECK (("file_nodes"."id" = '00000000-0000-0000-0000-000000000000') = ("file_nodes"."created_by" IS NULL)),
	CONSTRAINT "file_nodes_kind_check" CHECK ("file_nodes"."kind" in ('file', 'folder')),
	CONSTRAINT "file_nodes_status_check" CHECK ("file_nodes"."status" in ('pending', 'ready')),
	CONSTRAINT "file_nodes_kind_status_columns_check" CHECK ((
        ("file_nodes"."kind" = 'folder' AND "file_nodes"."status" = 'ready'
          AND "file_nodes"."storage_key" IS NULL AND "file_nodes"."size" IS NULL AND "file_nodes"."content_type" IS NULL)
        OR ("file_nodes"."kind" = 'file' AND "file_nodes"."status" = 'pending'
          AND "file_nodes"."storage_key" IS NOT NULL AND "file_nodes"."size" IS NULL AND "file_nodes"."content_type" IS NULL)
        OR ("file_nodes"."kind" = 'file' AND "file_nodes"."status" = 'ready'
          AND "file_nodes"."storage_key" IS NOT NULL AND "file_nodes"."size" IS NOT NULL AND "file_nodes"."content_type" IS NOT NULL)
      )),
	CONSTRAINT "file_nodes_parent_id_file_nodes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."file_nodes"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "file_nodes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
-- ルート行（固定 uuid = ROOT_FILE_NODE_ID。packages/db/src/schema.ts）。parent_id は自分自身を指し、created_by は
-- この行だけ NULL にする。DDL と DML は同一トランザクションに混ぜられないため別の文にする。
INSERT INTO "file_nodes" ("id", "parent_id", "name", "kind", "status", "storage_key", "size", "content_type", "created_by", "created_at", "updated_at", "version")
VALUES ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', '', 'folder', 'ready', NULL, NULL, NULL, NULL, now(), now(), 1);
