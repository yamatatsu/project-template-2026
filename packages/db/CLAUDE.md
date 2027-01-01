# CLAUDE.md — packages/db

drizzle のスキーマ / DB クライアント / マイグレーション（`@icasu/db`）。本番 DB は
Aurora DSQL、ローカルは docker-compose の Postgres。**両方で同じスキーマ・同じ
マイグレーション経路を使う**（環境差を作らない）。

## 構成と exports

```
src/
  schema.ts          # スキーマ変更で触る
  client.ts          # 接続（DSQL / ローカル）を変えるときに触る
  migration/         # マイグレーションの仕組みを変える・バグを直すときに触る
    runner.ts        # 自前ランナー（後述）
    cli.ts           # `vp run db:migrate` のエントリ
    handler.ts       # CDK Trigger 用の Lambda ハンドラ
    folder.ts        # ddl/ の絶対パス
    ddl.test.ts      # DSQL が受け付けない制約の追加が ddl/ に無いことの検査
    ddl/             # drizzle-kit が生成する SQL とスナップショット
```

| export           | 実体                      | 役割                                                          |
| ---------------- | ------------------------- | ------------------------------------------------------------- |
| `.` / `./schema` | `src/schema.ts`           | drizzle スキーマ（enum 値配列・行型も含む）                   |
| `./client`       | `src/client.ts`           | drizzle クライアント（`DATABASE_URL` / `DSQL_ENDPOINT` 切替） |
| `./migrations`   | `src/migration/folder.ts` | マイグレーションフォルダの絶対パス                            |

`runner.ts` / `cli.ts` / `handler.ts` は package export しない。ハンドラは `apps/iac` が
`NodejsFunction` の `entry` にファイルパス直指定で参照する。SQL フォルダを `migrations/` でなく `migration/ddl/` と呼ぶのは、仕組み側の
ファイル群と資産を兄弟に並べて紛らわしくしないため。

**`folder.ts` と `ddl/` は同階層に置く**。`folder.ts` は `import.meta.url` でパスを解決し、
esbuild はこれをバンドル出力の位置基準のまま残すため、Lambda バンドル（`apps/iac` の
`Migration` construct が出力の隣に `ddl/` をコピーする）とソースの両方で `./ddl` が成立する
必要がある。どちらかだけを移動すると本番のマイグレーションが実行時に SQL を見失う。

## スキーマを書くときのルール（DSQL 互換）

Aurora DSQL は Postgres 互換だがドロップイン置き換えではない。ローカル Postgres では
より緩い書き方でも動いてしまうため、**常に DSQL で通る形で書く**:

- **テーブルオブジェクトの export は `Table` サフィックス**（`tasksTable` / `usersTable`）。行型
  （`Task` / `NewTask`）やドメインエンティティ（`entities/task.ts` の `Task`）と衝突させず、値か型かを
  名前で区別するため。`pgTable` の第 1 引数（SQL のテーブル名）は複数形のまま（`'tasks'`）。
- **`pgEnum` は使わない**（`CREATE TYPE ... AS ENUM` 非対応）。`text` + `{ enum: [...] }` +
  `check()` で表現する。値配列（`taskStatusValues` 等）は列型と `check()` 制約を組むために
  `schema.ts` が持つ。**app 側の単一定義源は `apps/backend/src/entities/` で、こちらはその複製**
  （package は app を import できないため。値を足すときは両方を揃える）。
- **テーブル間の参照には外部キーを張る**（足し方は後述。根拠は
  [ADR 0021](../../docs/adr/0021-foreign-keys.md)）。`ON DELETE` は既定の `NO ACTION` にし、`CASCADE` は親と一緒に消す
  子だけに使う。`CASCADE` で消える行も 1 トランザクション 3,000 行の上限に数えられる。違反したときの
  扱いは [`docs/specs/optimistic-lock.md`](../../docs/specs/optimistic-lock.md)。
- **索引は `index()` ではなく `unique()` で、`CREATE TABLE` の中に作る。** DSQL は `CREATE INDEX ASYNC` しか受け付けず、
  ローカルの Postgres はその構文を受け付けない。重複しうる列の索引には末尾に `id` を足す（例: `task_comments`）。
- **連番 PK（`serial` 等）は使わない。** PK は `uuid().defaultRandom()`。DSQL 自体は
  identity column をサポートするが、分散 DB では連番がホットスポットを生むため採用しない。
- **列の値は DB のデフォルトではなくアプリが決める。** スキーマには `.default()` を付けず、制約
  （nullability・CHECK・unique）だけを持たせるのが基本。業務的な既定値（`status='todo'` 等）はドメイン層、
  記録メタデータ（`version`・`createdAt`/`updatedAt`）は repo と、値の決定はアプリ側の責務にする。例外は
  `id` の `defaultRandom()` だけ（surrogate key 生成の保険。ただし insert 時はアプリも uuid を明示する）。
  `$onUpdate` も使わない。
- **全テーブルに楽観ロック用の `version` 列を必ず持たせる**（`schema.ts` の `versionColumn()` を
  使う。`integer` NOT NULL、default は付けない）。初期値（1）や増分（`version + 1`）はアプリが与え、
  更新は `WHERE version = <読み取り値>` に一致した行だけ更新して lost update を検出する。**新規テーブルでも
  最初から入れる**こと。DSQL は後から NOT NULL 列を追加できず（ADD COLUMN に NOT NULL 不可・
  SET NOT NULL 不可）、新しいテーブルへ全行をコピーして差し替えることになるため。
- **1 トランザクションに DDL は 1 文まで・DDL と DML の混在不可。** マイグレーションの
  実行方式はこの制約に合わせてある（後述）。
- **NOT NULL 列を既存テーブルに追加するときは、新しいテーブルへ行をコピーして差し替える**（後述）。

## マイグレーション

### フロー

1. `src/schema.ts` を編集する。
2. `vp run db:generate` — SQL とスナップショットを `src/migration/ddl/` に生成。
3. 生成された SQL が上記の DSQL 互換ルールに収まっているか確認してコミット。
4. 適用:
   - **ローカル**: `vp run db:migrate`（ルートの `.env` の `DATABASE_URL` に対して実行）。
   - **AWS**: `cdk deploy` 中に DbStack の Trigger が自動適用する
     （`apps/iac/src/stacks/db/migration.ts`）。手動適用は不要。

**適用済みのマイグレーションファイルは編集しない。** ランナーが内容を SHA-256 で検証し、
変更を検出すると失敗する。直したいことがあれば新しいマイグレーションを追加する。

`db:push` はローカルの試行錯誤用（マイグレーションを生成せず直接反映）。適用履歴と
乖離するため、使ったらローカル DB を作り直す（`docker compose down -v`）。

### 外部キーを足す

この節と次の節の手順は公式ドキュメントに基づくもので、**実際の DSQL では未確認**。初めて使うときは、先に空のクラスタで試す。

`db:generate` は外部キーを `ALTER TABLE ... ADD CONSTRAINT` として出す。**DSQL は `NOT VALID` の無い追加を拒むが、
ローカルの Postgres は通す**ので、生成された SQL を必ず手で直す（直し忘れは `ddl.test.ts` が落とす）。

- **新しいテーブル**: `CREATE TABLE` の中へ移し、参照先のテーブルを先に作る。
- **既存のテーブル**: 文の末尾に `NOT VALID` を付ける（`CHECK` の追加も同じ）。以後の書き込みには効くが、既存の行は
  確かめられていない。既存の行の検証は DSQL だけの構文なので、マイグレーションには書かず、デプロイの後に人が流す。
  結果は `sys.jobs` で確かめる。

  ```sql
  ALTER TABLE ASYNC "<table>" VALIDATE CONSTRAINT "<constraint>";
  ```

### データを残して NOT NULL 列を足す

`db:generate` が出す `ADD COLUMN ... NOT NULL` は DSQL で通らない。次の文に書き換える（スナップショットは最終の
スキーマを表すので、そのままでよい）。コピーの後の書き込みは失われるので、API への書き込みを止めて流す。

1. NOT NULL 列を含む新しいテーブルを、別の名前で作る。主キーと unique の制約名は元のテーブルと重ねられない。
   自分自身を指す外部キー（`file_nodes.parent_id`）は外しておき、コピーの後に `NOT VALID` を付けて足す（分けてコピーすると、
   親より先に入った子が違反になる）。
2. 新しい列の値を埋めながら `INSERT INTO ... SELECT` でコピーする。1 文 3,000 行までなので、多ければ分ける。
3. 元のテーブルを指す外部キーを `DROP CONSTRAINT` し、元のテーブルを `DROP TABLE` する。
4. 新しいテーブルを `RENAME TO` で、制約を `RENAME CONSTRAINT` で元の名前にする。
5. 3 で外した外部キーを、`NOT VALID` を付けて足し直す。

### 固定行（システム行）をマイグレーションで投入する

`file_nodes` のルート行のように、テーブルに固定 uuid の実体行を 1 つ持たせたいときは、
`CREATE TABLE` の**次の文**として `INSERT` を `--> statement-breakpoint` で区切って置く
（DDL と DML を同一トランザクションに混ぜられないため。詳細は
[`docs/specs/file-storage.md`](../../docs/specs/file-storage.md)）。uuid はコードと共有する定数
（例 `ROOT_FILE_NODE_ID`）としてリテラルで書き、`schema.ts` と app 側の単一定義源（既知の負債として
複製）の両方に同じ値を置く。

### ランナー（`src/migration/runner.ts`）が自前実装である理由

drizzle 標準の `drizzle-orm/node-postgres/migrator` は (1) ファイル全体を
1 トランザクションで実行し、(2) 管理テーブルに `SERIAL` を使うため、どちらも DSQL で
動かない。自前ランナーは `--> statement-breakpoint` で分割した文を 1 文ずつ独立した
トランザクションで実行し、適用済みタグを `__migrations` テーブル（`tag` text PK +
`hash` + `applied_at`）に記録する。ローカル Postgres でも同じ経路を使う。

### forward-only 運用と部分適用

文単位で実行するため、ファイル途中で失敗すると「一部適用・記録なし」になり得る
（DSQL は複数 DDL をまとめてロールバックできない）。再実行は同ファイルの先頭からに
なるので、失敗した文を修正するか、DB 側を手で前進させて解消する。ロールバック用の
逆マイグレーションは作らない。

## 接続（`src/client.ts`）

- ローカル / CI: `DATABASE_URL`。
- DSQL: `DSQL_ENDPOINT`（+ `DSQL_REGION`）。固定パスワードが無いため、新規接続のたびに
  `@aws-sdk/dsql-signer` で短命の IAM トークンを署名する。

## コマンド（このパッケージ内から）

| 目的                             | コマンド             |
| -------------------------------- | -------------------- |
| マイグレーション生成             | `vp run db:generate` |
| マイグレーション適用（ローカル） | `vp run db:migrate`  |
| 動作確認用データ投入（ローカル） | `vp run db:seed`     |
| DB の作り直し（ローカル）        | `vp run db:reset`    |
| 型チェック                       | `vp check`           |
| マイグレーションの検査           | `vp test`            |

`db:seed`（`src/seed.ts`）はローカル動作確認用のデータ投入。member / admin の 2 ユーザー
（oidc-server-mock の `member-user` / `admin-user` に対応）とタスクを冪等に入れる。`DATABASE_URL`
に対してのみ実行し、`DSQL_ENDPOINT` が設定されていれば本番誤投入を避けるため拒否する。

`db:reset`（`src/reset.ts`）は `public` スキーマごと消してマイグレーションを当て直す（E2E の前処理）。
`DATABASE_URL` がローカル（`localhost` / `127.0.0.1`）を指すときだけ実行する。
