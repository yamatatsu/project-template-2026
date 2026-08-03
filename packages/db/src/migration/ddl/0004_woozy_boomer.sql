CREATE TABLE "file_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"storage_key" text,
	"size" bigint,
	"content_type" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "file_nodes_parent_id_name_unique" UNIQUE("parent_id","name"),
	CONSTRAINT "file_nodes_kind_check" CHECK ("file_nodes"."kind" in ('file', 'folder')),
	CONSTRAINT "file_nodes_status_check" CHECK ("file_nodes"."status" in ('pending', 'ready')),
	CONSTRAINT "file_nodes_kind_status_columns_check" CHECK ((
        ("file_nodes"."kind" = 'folder' AND "file_nodes"."status" = 'ready'
          AND "file_nodes"."storage_key" IS NULL AND "file_nodes"."size" IS NULL AND "file_nodes"."content_type" IS NULL)
        OR ("file_nodes"."kind" = 'file' AND "file_nodes"."status" = 'pending'
          AND "file_nodes"."storage_key" IS NOT NULL AND "file_nodes"."size" IS NULL AND "file_nodes"."content_type" IS NULL)
        OR ("file_nodes"."kind" = 'file' AND "file_nodes"."status" = 'ready'
          AND "file_nodes"."storage_key" IS NOT NULL AND "file_nodes"."size" IS NOT NULL AND "file_nodes"."content_type" IS NOT NULL)
      ))
);
--> statement-breakpoint
-- ルート行（固定 uuid = ROOT_FILE_NODE_ID。packages/db/src/schema.ts）。parent_id / created_by は
-- 自分自身を指す「システム行」。DDL と DML は同一トランザクションに混ぜられないため別文にする
-- （docs/adr/0007-file-tree-parent-id.md）。ルート行は一覧・検索から除外し、書き込みの対象にもしない。
INSERT INTO "file_nodes" ("id", "parent_id", "name", "kind", "status", "storage_key", "size", "content_type", "created_by", "created_at", "updated_at", "version")
VALUES ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', '', 'folder', 'ready', NULL, NULL, NULL, '00000000-0000-0000-0000-000000000000', now(), now(), 1);
