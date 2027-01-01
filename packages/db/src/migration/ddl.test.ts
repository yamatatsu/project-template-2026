import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { migrationsFolder } from './folder.ts';

// DSQL は、既存のテーブルへの FOREIGN KEY と CHECK の追加に NOT VALID を必須とする。ローカルの Postgres は無くても
// 通し、drizzle-kit も付けずに生成するので、デプロイするまで気付けない。

const migrationFiles = readdirSync(migrationsFolder).filter((name) => name.endsWith('.sql'));

describe('migrations', () => {
  it.each(migrationFiles)('%s adds no constraint that DSQL rejects', (name) => {
    const content = readFileSync(join(migrationsFolder, name), 'utf8');

    expect(findRejectedConstraints(content)).toEqual([]);
  });
});

describe('findRejectedConstraints', () => {
  it.each([
    'ALTER TABLE "a" ADD CONSTRAINT "fk" FOREIGN KEY ("b_id") REFERENCES "public"."b"("id") ON DELETE no action;',
    'alter table a\n  add foreign key (b_id)\n  references b (id);',
    'ALTER TABLE "a" ADD COLUMN "b_id" uuid REFERENCES "b"("id");',
    `ALTER TABLE "a" ADD CONSTRAINT "c" CHECK ("x" in ('y'));`,
    'ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES b (id) NOT VALID, ADD FOREIGN KEY (c) REFERENCES c (id);',
    'ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES b (id); -- NOT VALID',
    'DROP TABLE c\n--> statement-breakpoint\nALTER TABLE a ADD FOREIGN KEY (b) REFERENCES b (id)',
    'CREATE TABLE b (id uuid); ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES b (id);',
  ])('reports %s', (statement) => {
    expect(findRejectedConstraints(statement)).toHaveLength(1);
  });

  it.each([
    'ALTER TABLE "a" ADD CONSTRAINT "fk" FOREIGN KEY ("b_id") REFERENCES "b"("id") NOT VALID;',
    'CREATE TABLE "a" ("b_id" uuid, CONSTRAINT "fk" FOREIGN KEY ("b_id") REFERENCES "b"("id"));',
    'ALTER TABLE "a" ADD COLUMN "b_id" uuid;',
    'ALTER TABLE "a" DROP CONSTRAINT "a_status_check";',
    '-- ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES b (id);\nDROP TABLE a;',
  ])('accepts %s', (statement) => {
    expect(findRejectedConstraints(statement)).toEqual([]);
  });
});

/** NOT VALID の無い FOREIGN KEY / CHECK の追加を含む ALTER TABLE 文を返す。 */
function findRejectedConstraints(content: string): string[] {
  return (
    content
      // 区切りの行もコメントの形をしているので、消す前に文の終わりに変える。
      .replaceAll('--> statement-breakpoint', ';')
      .replaceAll(/--.*$/gm, '')
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => /^alter\s+table\b/i.test(statement))
      .filter((statement) => {
        const added = statement.match(/\breferences\b|\bcheck\s*\(/gi)?.length ?? 0;
        const notValid = statement.match(/\bnot\s+valid\b/gi)?.length ?? 0;
        return added > notValid;
      })
  );
}
