# 実装計画 0001 — S3 オフロード型ファイル管理

- ステータス: **実装済み**。設計の生きた記述は [`docs/specs/file-storage.md`](../specs/file-storage.md)
  へ転記済み（本ドキュメントは実装当時の計画として残す）。
- 対象: `packages/db` / `packages/object-storage`（新規）/ `apps/backend` / `apps/frontend` / `apps/iac` /
  `docker-compose.yml`
- **実装時の主な変更点**:
  - Garage のブートストラップ（§8.1）は、手動の `layout assign` / `key import` ではなく
    `garage server --single-node --default-bucket` に一本化した。より単純で、cookbook の
    マルチノード手順を単一ノード用に手で調整する必要が無い。init コンテナに残る仕事は CORS だけに
    なったため、ADR 0006 のとおり公式イメージ + ワンショット init コンテナ（`docker/garage/init.sh`）
    の構成になっている。
  - wire のスキーマ名は名詞始まりに統一した（`folderInputSchema` / `fileUploadInputSchema` /
    `fileNodeInputSchema` / `fileNodeLocationInputSchema`。§6.1 の初期案は動詞始まりだったが
    `apps/backend/CLAUDE.md` の命名規約に合わせて設計監査で修正した）。
  - OCC abort（`OC001`）・unique 制約違反の判定は、drizzle が `DrizzleQueryError.cause` に生エラーを
    ラップすることを踏まえ `cause` チェーンを辿る形にした（`repositories/shared/index.ts`）。
  - 親フォルダ版の増分 UPDATE が 0 行（実在確認後に親が削除された TOCTOU）の場合はトランザクション
    全体を rollback するようにした（`addFileNode` / `saveFileNode`）。`docs/specs/optimistic-lock.md`
    に一般則として追記済み。
  - `reuseUploadTarget` の UPDATE に `kind='file' AND status='pending'` の述語を追加し、③ の確定と
    競合したときに ready 行の `storageKey` を破壊しないようにした。
  - アップロード確定（③）で `ready` 行への再確定は 404 ではなく 409 を返す（行は実在するため）。
- 関連仕様: [`docs/specs/backend-architecture.md`](../specs/backend-architecture.md)（BFF のレイヤ設計）・
  [`docs/specs/optimistic-lock.md`](../specs/optimistic-lock.md)（楽観ロック）・
  [`docs/specs/logs.md`](../specs/logs.md)（監査ログ）
- 先行計画: [`0000-authz-simple-rbac.md`](0000-authz-simple-rbac.md)（`auth({ action })` の RBAC）

このドキュメントは実装者が他の文脈を知らなくても着手できるよう、**現状・設計判断・手順・受け入れ条件**を
自己完結で書いてある。着手前にこの計画と上記リンクに目を通すこと。

### この計画が拠って立つ決定（ADR）

**「なぜその選択なのか」「何を検討して採らなかったのか」は ADR にある**（この計画では再説しない）。
実装中に「この方針を変えたい」と思ったら、まず該当 ADR の「見直す条件」を読むこと。

| ADR                                                 | 決定                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------- |
| [0001](../adr/0001-svar-file-manager.md)            | SVAR File Manager を使い、同梱の `RestDataProvider` は使わない               |
| [0002](../adr/0002-presigned-direct-s3-transfer.md) | ファイル実体は BFF を経由せず presigned URL でブラウザ ⇄ S3 を直結する       |
| [0003](../adr/0003-presign-signature-in-url.md)     | presign の署名は URL クエリに持たせる（CloudFront signed cookie を採らない） |
| [0005](../adr/0005-object-storage-package.md)       | S3 アクセスは `@icasu/object-storage` に切り出す                             |
| [0006](../adr/0006-garage-for-local-s3.md)          | ローカルの S3 互換ストレージに Garage を使う                                 |
| [0007](../adr/0007-file-tree-parent-id.md)          | ツリーは `parentId` 参照で表し、S3 のキーは論理パスから独立させる            |
| [0008](../adr/0008-file-audit-log-exceptions.md)    | ファイル操作の監査ログは logs.md の 2 つの方針に例外を作る                   |

（[0004](../adr/0004-file-tree-path-and-storage-key.md) は 0007 に置き換わった。参照しないこと。）

---

## 1. 目的とスコープ

フロントエンドのサイドメニューに「ファイル」を足し、[SVAR React File Manager](https://svar.dev/react/filemanager/)
で共有ファイルツリーを操作できるようにする。ファイル実体は S3 に置き、**アップロード / ダウンロードは
BFF を通さず presigned URL でブラウザ ⇄ S3 を直結する**（10MB 超を扱うため）。

**やる**

- `file_nodes` テーブル（ファイル / フォルダの単一ツリー）とマイグレーション。
- S3 アクセスを閉じ込める `@icasu/object-storage`。
- BFF のファイル API（一覧・検索・作成・アップロード確定・リネーム/移動・削除・URL 発行）。
- SVAR File Manager を組み込んだ `/files` 画面とサイドメニュー項目。
- フォルダ作成 / アップロード / ダウンロード / リネーム / 移動 / 削除 ＋ 画像サムネイル・プレビュー
  ＋ サーバサイド検索。
- ローカル開発用の S3 互換ストレージ（Garage）を docker-compose に追加。
- IaC: ファイル用 S3 バケット（CORS 込み）と Lambda への配線。

**やらない（この計画では）**

- **コピー**（`copy-files` / paste）。`menuOptions` で widget のメニューから落とす。
  コピーは「S3 の書き込みと複数行の DB 書き込みを 1 リクエストで連鎖させる」**唯一の操作**で、
  部分失敗のセマンティクス・`pending` コピーのライフサイクル・件数上限を単独で必要とする。
  設計の単純さを優先して初期スコープから外す（§13-8）。
- マルチパートアップロード（[ADR 0002](../adr/0002-presigned-direct-s3-transfer.md) で不採用。§13-7）。
- ファイルの世代管理（同名上書きの履歴）・ゴミ箱・公開共有リンク・タグ。
- ユーザーごとのマイフォルダ（**ツリーは全員共有の 1 本**）と行レベル認可。
- ウイルススキャン・サーバサイドのサムネイル生成（プレビューは原本を presigned GET で直接表示する）。

## 2. SVAR File Manager の設計制約

採用と `RestDataProvider` 不採用の根拠、および widget が課す制約の一覧は
[ADR 0001](../adr/0001-svar-file-manager.md)。ここには**実装がその制約をどう捌くか**だけを書く
（f・g は ADR に無い実装上の注意）。

| #   | 制約                                                                                                                        | 本計画での扱い                                                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a   | `data` は**フラットな配列**で、各要素の `id` は**パス文字列**（`'/Code/Button.js'`）。ルート `'/'` は widget が内部生成する | パス id は widget に見せる表示用の文字列と割り切り、**各要素に uuid を追加プロパティで載せて運ぶ**。サーバはパスを一切知らない → §3・§9.3                                  |
| b   | 同梱の `RestDataProvider` は、アップロードを `create-file` で **multipart として自前バックエンドへ送る**前提                | **使わない。** `api.intercept()` で全データアクションを自前配線し、Hono RPC（`AppType`）へ繋ぐ → §9                                                                        |
| c   | widget は楽観ロックの**版を知らない**                                                                                       | `IEntity` は `[key: string]: any` を許すので、一覧レスポンスの `version` を各要素に載せて運ぶ。intercept 内で `api.getFile(id)` から読んで `expectedVersion` に詰める → §9 |
| d   | 既定のアイコンが**外部 CDN**（`https://cdn.svar.dev/icons/...`）から SVG を引く                                             | `icons="simple"`（アイコンフォント）にする                                                                                                                                 |
| e   | 検索は**読み込み済みデータのクライアント側フィルタ**。遅延読み込みと併用すると壊れる                                        | `intercept('filter-files')` でサーバサイド検索に差し替える                                                                                                                 |
| f   | `Filemanager` は `class`/`style`/`css` を受け取らず、親に**明示的な高さ**が要る。CSS は独自の `.wx-*`                       | ラッパ div でスコープし、ページを `h-full` で組む                                                                                                                          |
| g   | `@svar-ui/react-core` / `-menu` / `-grid` を引き込みバンドルが増える                                                        | `/files` ルートを遅延ロードして初期バンドルから外す                                                                                                                        |

そのほか運用上の注意:

- 依存追加は `pnpm-dependencies` skill に従う。`minimumReleaseAge`（21 日）があるため、**publish 直後の
  `@svar-ui/*` は CI で落ちる**。手元で入っても油断しない。
- リネームの重複名は widget が `.new` を挿入して回避する（`/file.new.txt`）。サーバ側の
  `unique(parent_id, name)` と衝突したら 409 を返し、widget のストアを再同期する。

## 3. ドメイン設計

構造の根拠は [ADR 0007](../adr/0007-file-tree-parent-id.md)（代案とその棄却理由もそこ）。
ここでは**実装が従うべき形**だけを書く。

### 3.1 テーブルは 1 本、ドメインは直和

ファイルとフォルダを**同一テーブル**（`file_nodes`）で表す一方、**ドメインの型は `kind` と `status` で
判別する直和**にする（§3.4）。この非対称は意図的なので、どちらか片方に揃えないこと。

- **テーブルを `folders` / `files` に割らない**（棄却の理由は
  [ADR 0007](../adr/0007-file-tree-parent-id.md)「検討した代案」）。`unique(parent_id, name)` が file と
  folder を跨いで効くことが要る。
- 代償として DB 側に nullable 列（`storage_key` / `size` / `content_type`）が出るが、**すべて `kind` /
  `status` の 2 つの判別子で決まり**、`check` 制約が整合を担保する（§4.1）。
- **その nullable を内側へ持ち込まない。** 行 → 直和の parse を repo の境界で 1 回だけ払い、ドメインと
  read の wire には「あるかもしれない」列を出さない（§3.5・§6.1）。

### 3.2 ツリーの表現 —— `parentId` 参照

**パス列は一切持たない。** 各行は親の uuid（`parentId`）と `name` だけを持つ。

- **サーバはパスという概念を知らない。** widget が要求するパス文字列は表示用の id にすぎず、
  フロントがツリーを降りながら組み立てる（§9.3）。
- 遅延読み込みは `WHERE parent_id = $1` の 1 クエリ。クライアントは開こうとしている行を直前の一覧で
  既に持っているので、**「パス → 行」の解決は発生しない**。
- 「同じフォルダに同名は作れない」は `unique(parent_id, name)` が担う。
- **ルートは固定 uuid の実体行**として持つ（マイグレーションで 1 行入れる。形は §4.1）。

**フォルダのリネームも移動も 1 行の CAS UPDATE で終わる。** 子孫にも S3 にも触らないので（§3.3）、
子孫の件数に関わらず **O(1)** で、版の stale もサブツリー再取得も件数上限も発生しない。

### 3.3 ストレージキーを論理位置から独立させる

**S3 のオブジェクトキーは `files/{uuid}/{sanitized-name}` で固定し、ツリー上の位置と連動させない**
（キー末尾に元のファイル名を残す理由も含め、根拠は [ADR 0007](../adr/0007-file-tree-parent-id.md)）。
これにより**リネームも移動も S3 を一切触らない純粋な DB 更新**で終わる。**名前の真実の源は DB の
`name`**（§13-6）。

### 3.4 型と状態遷移（`apps/backend/src/entities/file-node.ts`）

**判別子（`kind` / `status`）ごとに型を割り、nullable を 1 つも持たせない。** 判別可能ユニオンにするのは
nullable を減らすため以上に、`kind` に値が増えたとき（symlink 等）に**分岐漏れをコンパイラが全部指摘する**
ようにするため。判別子を落として構造だけで分けてはいけない —— TypeScript は構造的部分型なので、
`Folder` に `File` がそのまま代入でき、直和が直和にならない。

```ts
export const fileNodeKindValues = ['file', 'folder'] as const;
export const fileNodeStatusValues = ['pending', 'ready'] as const;

type FileNodeBase = {
  id: string;
  parentId: string; // 親フォルダの uuid。ルート直下は固定のルート uuid
  name: string;
  createdBy: string;
};

export type Folder = FileNodeBase & { kind: 'folder' };

// storageKey は採番済みだが、実体はまだ S3 に無い（§6.2 の ① と ② の間）
export type PendingFile = FileNodeBase & { kind: 'file'; status: 'pending'; storageKey: string };

// HeadObject で検証済み。size / contentType はここで初めて存在する
export type ReadyFile = FileNodeBase & {
  kind: 'file';
  status: 'ready';
  storageKey: string;
  size: number; // HeadObject で検証した実バイト数
  contentType: string;
};

export type FileNode = Folder | PendingFile | ReadyFile;
```

- `Folder` は `status` を**持たない**。「folder は常に `ready`」という DB 上の縮退（§4.1）を型に持ち込まない。
- `createFolder(command, { id }): Folder` — フォルダを組み立てる。
- `createUploadTarget(command, { id, storageKey }): PendingFile` — アップロード先を確保する。
- **`markUploaded(file: PendingFile, { size, contentType }): ReadyFile`** —— 受け取れるのが `PendingFile`
  だけなので、**二重アップロードはドメイン関数を呼ぶ前に型で止まる**。`err({ type: 'already-uploaded' })`
  は要らない。「既に `ready` の行に対する再確定を 409 にする」のは**業務判断なのでルート層が持つ**
  （repo から読んだ `FileNode` を `status` で分岐する）。
- **`relocate*` は循環の起こりうる folder と、起こりえない file で分ける。** 「ファイルの移動では祖先を
  辿らない」を散文ではなく型で言う。こうするとルート層は分岐を書かざるを得なくなり、
  `findAncestorIds` の呼び忘れが型で防げる。

  ```ts
  export function relocateFolder(
    folder: Folder,
    to: { parentId: string; name: string },
    { ancestorIds }: { ancestorIds: string[] },
  ): Result<Folder, { type: 'cyclic-move' }>;

  // 状態（pending / ready）を入出力で保つ。失敗要因が無いので Result にしない
  export function relocateFile<T extends PendingFile | ReadyFile>(
    file: T,
    to: { parentId: string; name: string },
  ): T;
  ```

  - **守る不変条件: フォルダを自分自身または自分の子孫の下へ移せない。** ツリーが到達不能な自己参照に
    崩壊する。判定は「移動先の祖先の中に自分がいるか」で、**`ancestorIds`（移動先からルートまでの
    祖先 id 列）を引数で注入する** —— ドメインは DB を触らないので、辿るのはルート（アプリケーション層）の
    仕事。`ancestorIds.includes(folder.id)` または `parentId === folder.id` なら `err({ type: 'cyclic-move' })`。
  - wire の検証はこれを弾けない（形式としては正当な uuid だから）。**ドメインの責務**。
  - **リネームと移動は分けない。** `PUT /files/:id` のボディは全体置換なので、サーバは受信形から
    「リネームか移動か」を判別できない。ドメインを widget のアクション（`rename-file` / `move-files`）
    単位で割るのは上位の都合を下位に持ち込む依存の逆流になる。widget のアクション分岐は intercept
    （フロント）に閉じる。**ここで割っているのは widget のアクションではなく、不変条件の有無**。

`markUploaded` と `relocate*` が、この計画でドメイン層を積むことを正当化する本物の不変条件を持つ
（0000 の「空でも席がある」層とは違う）。

**祖先の取得はルート層が repo に頼む。** `findAncestorIds(parentId)` が `parent_id` を上へ辿って id 列を
返す（ルート行に到達したら終わり）。**深さに上限を設けて有界にする**（例 64。超えたら 400）。
`relocateFile` は `ancestorIds` を要求しないので、**辿るのは `relocateFolder` に入る経路だけ**になる。

**祖先を読んでから書くまでの TOCTOU は、書き込み集合をわざと重ねて OCC に拾わせる**（§6.6）。
`ancestorIds` の判定は「読んだ時点で循環しない」しか言えず、その間に相手が逆向きの移動を確定させれば
循環は成立する。ドメインはこの競合を知らない —— **`relocateFolder` の責務は判定だけ**で、競合の顕在化は
repo（書き込みの組み立て）の仕事。

**監査イベント（`file.renamed` / `file.moved`）はルート層が旧値との比較で決める。** `name` だけ変われば
`renamed`、`parentId` だけなら `moved`、**両方変われば `moved` に倒す**（移動の方が影響が大きい）。
ドメインはイベント名を知らない。

記録メタデータ（`version`・`createdAt`/`updatedAt`）はドメインに持たせない（repo が `Persisted<T>` で運ぶ）。

### 3.5 nullable は repo の境界で殺す

DB 行（`FileNodeRow`）は nullable を持つ。**repo が行 → 直和の parse を 1 回だけ払い、それより内側には
nullable を出さない**（parse, don't validate）。ドメイン層に `storage_key: string | null` を持ち込むと、
`check` 制約が既に排除した組み合わせを全ての呼び出し側が何度も確認することになる。

```ts
function rowToFileNode(
  row: FileNodeRow,
): Result<FileNode, { type: 'inconsistent-row'; id: string }>;
```

- `kind` → `status` の順に分岐し、`storage_key` / `size` / `content_type` が期待どおり埋まっているかを確かめる。
- `check` 制約（§4.1）があるので `err` は実質到達しないが、**DB は外部境界なので throw せず `Result` で返す**
  （[`.claude/rules/result-type.md`](../../.claude/rules/result-type.md) の「プログラマのバグ」枠ではない）。
  ルート層は 500 に倒す。
- 逆向き（ドメイン → 行）は、`kind === 'folder'` のとき `storage_key` / `size` / `content_type` に `null` を、
  `status` に `'ready'` を埋める。**DB の縮退表現を知っているのは repo だけ**にする。

## 4. ER 設計

### 4.1 `file_nodes`

DSQL 互換ルール（`pgEnum` 不可 / FK 不可 / 連番 PK 不可 / `.default()` を付けない / `version` 必須）に全面的に
従う。詳細は [`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md)。

| 列             | 型                           | 制約                  | 備考                                                           |
| -------------- | ---------------------------- | --------------------- | -------------------------------------------------------------- |
| `id`           | `uuid`                       | PK, `defaultRandom()` | insert 時はアプリも uuid を明示                                |
| `parent_id`    | `uuid`                       | not null              | 親フォルダの id（FK は張らない）。ルート行は自分自身を指す     |
| `name`         | `text`                       | not null              | `/` と制御文字を含まない                                       |
| `kind`         | `text` + `{ enum }`          | not null, `check`     | `file` / `folder`                                              |
| `status`       | `text` + `{ enum }`          | not null, `check`     | `pending` / `ready`。folder は常に `ready`                     |
| `storage_key`  | `text`                       | nullable              | folder は `null`                                               |
| `size`         | `bigint`（`mode: 'number'`） | nullable              | HeadObject で検証した実バイト数                                |
| `content_type` | `text`                       | nullable              |                                                                |
| `created_by`   | `uuid`                       | not null              | `users.id` へのアプリ層の参照（FK は張らない）。ルート行は例外 |
| `created_at`   | `timestamp`                  | not null              |                                                                |
| `updated_at`   | `timestamp`                  | not null              |                                                                |
| `version`      | `integer`                    | not null              | `versionColumn()`                                              |

**制約 / 索引**

- `unique(parent_id, name)` —— 同一フォルダ内の名前一意。この複合 unique の索引が
  `WHERE parent_id = $1` の走査にも効くので、`parent_id` 単独の索引は足さない。
  **この制約が file と folder を跨いで効くことが、テーブルを 1 本に保つ理由**（§3.1）。
- **`check` で `kind` と他列の整合を持たせる** —— 「folder は `storage_key` が null かつ `status = 'ready'`」。
  制約は DB の担当（[`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md)）なので、アプリのバグ経路を 1 つ塞ぐ。
- **nullable 3 列（`storage_key` / `size` / `content_type`）は 1 テーブルに寄せた代償**で、`check` が意味の
  ある組み合わせだけに絞る。**この nullable をアプリへ漏らさない**のは repo の責務（§3.5）。
  file 固有の必須属性が増えて `check` が読めなくなったときの次の一手（`file_blobs` への 1:1 分離）は
  [ADR 0007](../adr/0007-file-tree-parent-id.md) の「見直す条件」。
- **ルートは固定 uuid の実体行として持つ**（`kind='folder'`・`parent_id` は自分自身・`name` は `''`。
  `parent_id` を nullable にしない理由は [ADR 0007](../adr/0007-file-tree-parent-id.md)）。
  ルート行自体は一覧に出さず、削除・リネーム・移動も拒否する。
- **ルート行の `created_by` はルート uuid 自身を入れる**（`parent_id` の自己参照と対称の「システム行」の印）。
  ルート行はマイグレーションで入るが**その時点で `users` は空**（JIT provisioning）なので、NOT NULL の
  `created_by` はどの `users` 行も指せない。「参照整合性はアプリ層で担保する」
  （[`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md)）の**唯一の例外**なので、定数
  （`ROOT_FILE_NODE_ID`）に寄せてスキーマのコメントに書く。ルート行は read 経路に出ない（一覧・検索とも
  除外する）ので、`createdBy` を `users` に解決する箇所には到達しない。
- `status` を持つのは presign オフロードの必然。**サーバはバイトを見ないので「行はあるが実体がまだ無い」
  状態が必ず存在する**。一覧・検索は `status = 'ready'` で絞る。
- **`size` は `bigint`。** `integer` の上限（約 2.1GB）は将来のマルチパート対応（§13-7）と正面衝突し、
  DSQL では列型の変更にテーブル再作成が要る。1 語の差なので最初から広く取る。
- 検索（`name` の部分一致）は索引が効かずフルスキャンになる。データ量が小さい前提で許容する（§13-5）。
  加えて**検索結果にパスを付けるのに祖先を辿る再帰 CTE が要る**
  （[ADR 0007](../adr/0007-file-tree-parent-id.md) が常用経路の単純さと引き換えに受け入れたコスト）。

`kindValues` / `statusValues` は `packages/db/src/schema.ts` と `apps/backend/src/entities/file-node.ts` の
**両方に置く**（既知の負債。`taskStatusValues` と同じ扱い。値を足すときは両方揃える）。

### 4.2 マイグレーション

**ルート行の投入もマイグレーションで行う**（`CREATE TABLE` の次の文として `INSERT` を置く。DDL と DML を
別の文に分ける理由は [ADR 0007](../adr/0007-file-tree-parent-id.md)）。uuid はコードと共有する定数
`ROOT_FILE_NODE_ID` としてリテラルで書き、**`parent_id` と `created_by` の両方にこの uuid を入れる**
（自己参照 = システム行。`created_by` がどの `users` 行も指さない理由は §4.1）。

`pnpm db:generate` → 生成 SQL が DSQL 互換か目視確認（`CREATE TYPE` を吐いていない・FK が無い・
**`UNIQUE` が `CREATE TABLE` 内に入っている**こと。後付けの `CREATE UNIQUE INDEX` は DSQL では非同期作成に
なり挙動が変わる）→ コミット → `pnpm db:migrate`。

## 5. `@icasu/object-storage`（新規パッケージ）

パッケージに切り出す根拠と、`apps/backend` 内に置かない理由は
[ADR 0005](../adr/0005-object-storage-package.md)。扱いは `@icasu/db/client` と同じ（静的 import）。

### 5.1 公開面

```ts
// @icasu/object-storage
createUploadUrl(key, { contentType, contentLength }): Promise<{ url; headers; expiresIn }>
createDownloadUrl(key, { filename, disposition }): Promise<{ url; expiresIn }>
headObject(key): Promise<{ size: number; contentType: string | null } | null>
deleteObjects(keys: string[]): Promise<void>
```

`copyObject` は**置かない**（コピーは初期スコープ外。§13-8 で足すときに一緒に生やす）。
使わない公開面を先に作らない。

- 依存は `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`。
- 環境変数: `S3_BUCKET` / `AWS_REGION`、ローカルのみ `S3_ENDPOINT`・`S3_ACCESS_KEY_ID`・`S3_SECRET_ACCESS_KEY`。
  **`S3_ENDPOINT` があれば `forcePathStyle: true`**（ローカルにワイルドカード DNS が無いため）。
- 失敗は throw せず `Result` で返す（`.claude/rules/result-type.md`）。

### 5.2 署名は URL クエリに載せる / TTL は短く

方式（クエリ署名）と TTL は [ADR 0003](../adr/0003-presign-signature-in-url.md) の決定に従う。

- アップロード（PUT）: **5 分**。
- ダウンロード / プレビュー（GET）: **60 秒**。フロントは URL を保持せず、都度発行して即座に使う。

presigned URL が**発行後に認可を通らない bearer capability** であることは、TTL 以外にも 2 箇所へ効く
—— 発行時の入力検証が唯一の門になること（§6.1）と、ログに残さないこと（§6.4）。

## 6. BFF の API 設計

契約面は `AppType` 一本。ルートは 1 エンドポイント 1 ファイルで `src/routes/` 直下にフラット配置する。

| ファイル                         | エンドポイント                        | 用途                                                               |
| -------------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `files.list.ts`                  | `GET /files?parentId=`                | フォルダ直下の一覧（widget の `request-data`）。省略時はルート直下 |
| `files.search.get.ts`            | `GET /files/search?q=`                | サーバサイド検索（各ヒットにパスを付けて返す）                     |
| `files.post.ts`                  | `POST /files`                         | フォルダ作成 **または** アップロード開始（presigned PUT を返す）   |
| `files.$fileId.uploaded.post.ts` | `POST /files/:id/uploaded`            | アップロード完了の確定（HeadObject で検証）                        |
| `files.$fileId.put.ts`           | `PUT /files/:id`                      | リネーム / 移動（`expectedVersion` 必須）                          |
| `files.$fileId.delete.ts`        | `DELETE /files/:id`                   | 削除（フォルダは子孫ごと）                                         |
| `files.$fileId.content.get.ts`   | `GET /files/:id/content?disposition=` | presigned GET を返す                                               |

**複数選択の移動 / 削除はクライアントから N 回叩く。** バルク endpoint を作ると「PUT + `expectedVersion`」の
規約から外れた独自セマンティクスが生えるため、まずは素直に N 回に倒す。**代償は原子性** —— 10 件中 3 件目で
409 になれば 2 件だけ移動した状態で止まる。widget のストアは失敗時の `request-data` 再取得（§9.2）で
正しい状態に戻るが、「一部だけ動いた」という結果自体は残る。**これは意図した割り切り**で、
利便性より設計の単純さを採った。数十件で問題が出たら再検討する。

### 6.1 wire（`src/wire/file-node.ts`）

**wire も `kind` で判別する直和にする。** read 系（一覧・検索）に出る行は常に `ready` なので（後述）、
`size: number | null` と書くと**型が嘘をつく** —— folder では常に null、file では常に非 null なのに、
消費側は 4 通りを考えることになる。ドメインの直和（§3.4）をそのまま外まで通す。

```ts
type FileNodeResponseBase = {
  id: string; // uuid。フロントは widget の要素にこれを載せて運ぶ（§9.3）
  parentId: string;
  name: string;
  createdBy: string;
  meta: { version: number; createdAt: string; updatedAt: string };
};

// read 系に出るのは ready の file だけ。size / contentType は必ず埋まっている
export type FileNodeResponse =
  | (FileNodeResponseBase & { kind: 'folder' })
  | (FileNodeResponseBase & { kind: 'file'; size: number; contentType: string });

// 検索だけは、ヒットがどこにあるか分からないとユーザーが辿れないのでパスを添える。
// 祖先を辿る再帰 CTE で組み立てる（この endpoint 以外にパスは出てこない）。
export type FileNodeSearchHit = FileNodeResponse & { path: string };

// アップロード開始（§6.2 の ①）の返り値。この時点の行は pending なので size / contentType を持たない。
// FileNodeResponse を使い回すと「まだ無い値」を null で埋めることになるので、別型にする。
export type PendingFileResponse = FileNodeResponseBase & { kind: 'file' };

export type UploadTicketResponse = {
  file: PendingFileResponse;
  upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresIn: number };
};

export type ContentUrlResponse = { url: string; expiresIn: number };
```

- **ワイヤにパスは出てこない**（検索のヒットを除く）。widget に見せるパス id はフロントが組み立てる（§9.3）。
  サーバはツリー上の位置を `parentId` だけで扱う。
- `status` はワイヤに出さない。**一覧・検索に出る行は常に `ready`**（`WHERE status = 'ready'` で絞る。
  §4.1）で、upload ticket の `file` は確定前の仮の姿なので `status` を運ぶ必要がない（クライアントは
  3 段の途中にいることを自分で知っている）。**「出さない」を型でも言う**ため、read の型と upload ticket の
  型を分けてある（上のコード）。
- リクエストボディは**全フィールド必須**（optional を作らない）。
- `name`: 空でない / `/` と `\0`〜`\x1f` を含まない / `.` `..` そのものでない / 255 文字以下。
  **パス文字列を受け取らないので、パストラバーサルの入力面がそもそも存在しない**（`parentId` は uuid）。
- **`parentId` は形式（uuid）が正しいだけでは足りない —— 書き込み系は親フォルダの実在を確認する。**
  `POST /files` と `PUT /files/:id` は、`parentId` の行が `kind='folder'` かつ `status='ready'` か確かめ、
  無ければ **404**。DSQL では FK を張れず**参照整合性はアプリ層の担保**
  （[`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md)）なので、ここを抜くとナビゲーションから到達できない
  孤児行が作れてしまう。**この確認は check-then-act なので、実在確認だけでは並行時の孤児を防げない**
  —— 同じ親行の版を増分して競合を顕在化させる（§6.6）。
- **ルート行は書き込みの対象にしない。** `PUT` / `DELETE` の `:id` がルート uuid なら 400。
- **`size`（`POST /files` の file）: 正の整数 / 上限 100MB。** presigned URL は発行後に認可を通らない
  bearer capability（§5.2）なので、**発行時の検証が唯一の門**。ここを抜くと、認可されたユーザーが
  S3 の単発 PUT 上限（5GB）まで正規の経路で置ける。上限値は定数として持ち、将来のマルチパート対応
  （§13-7）の閾値と同じ値を使う。
- **`contentType`: `type/subtype` の形式（RFC 9110 の media type）に合致すること。** そのまま署名に載り、
  ダウンロード時の `Content-Type` として返るため。
- **`disposition`（`GET /files/:id/content`）: `inline` を要求できるのは、その行の `content_type` が
  ホワイトリスト内のときだけ。** 外なら `attachment` に倒す。フロント側にも同じ分岐を置く（§9.4）が、
  **クライアントの検証は UX であって security boundary ではない**
  （[`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)）—— RPC を直接叩けば HTML を `inline` で
  発行させられるので、サーバが `content_type` を見て独立に判断する。判定に要る値は DB にある。
- ワイヤ → ドメインの変換は `.transform` で済ませ、`Date → ISO 文字列` の encode は serializer 内で明示する。
- read（一覧・検索）は行から直接組む `rowToFileNodeResponse`、write はドメインの直和から組む
  `toFileNodeResponse`。**返り値型を `FileNodeResponse` に固定**して形が割れないことを型で保証する。
  read 側は `status = 'ready'` で絞った行しか受け取らないので、`kind` の分岐だけで union に写せる。

### 6.2 アップロードの 3 段

```
① POST /files { parentId, name, kind: 'file', contentType, size }
     → 行を status='pending' で作成、storageKey を採番、presigned PUT を発行
     → 201 { file, upload: { url, headers, expiresIn } }
② ブラウザ → S3 に直接 PUT（BFF は経由しない）
③ POST /files/:id/uploaded { expectedVersion }
     → 行が pending か確認（ready なら 409）
     → expectedVersion の一致を確認（不一致なら 409。ここより後は破壊的）
     → HeadObject で実在と実バイト数を確認
     → markUploaded → status='ready'
     → 200 { file }
```

- **③ の「行が `pending` か」の判定はルート層が持つ。** `markUploaded` は `PendingFile` しか受け取らない
  ので（§3.4）、ドメインには到達しない。二重確定を 409 にするのは HTTP の都合であって不変条件ではない。
- **`size` はクライアントの申告を信じない。** ③ の HeadObject が返した実バイト数で上書きする。
  ① の `size` は presigned PUT の `Content-Length` を署名に固定するためだけに使う。
- ① で `Content-Type` も署名に含める。クライアントが別の値で PUT すれば S3 が拒否する。
- ③ で HeadObject が空を返したら（＝② が失敗している）**行を削除して 409 を返す**。宙ぶらりんの `pending`
  行を残さない。**ただし削除の前に `expectedVersion` の一致を確かめる**（不一致なら行を残したまま 409）。
  ⑤ で行が再利用されていると、**旧チケットを持つ生存クライアントが、他人の進行中アップロードの行を
  消せてしまう** —— 破壊的操作を版の検証より前に置くと、「割り込まれていたら拒否する」
  （[`docs/specs/optimistic-lock.md`](../specs/optimistic-lock.md)）がこの経路にだけ効かなくなる。
- ② の失敗でクライアントが ③ に来ないケースは残る（タブを閉じた等）→ `pending` 行と孤児オブジェクトが
  溜まる。実体の掃除は当面しない（§13-3）が、**再試行経路は塞がないこと**（次項）。
- **① で同じ `(parentId, name)` の行が既にあり、それが `pending` なら再利用する**（`storageKey` を採番し
  直して presign し直す）。この手当てが無いと、**画面に出ていない行が unique 制約を占有し続け、同じファイルを
  上げ直すと名前重複 409 になってユーザーに回復手段がない**（一覧は `ready` だけを返すため、ユーザーには
  何も見えない）。`ready` の行との重複は従来どおり 409。
  **再利用は必ず版を増分する**（CAS は要らない。先に来た方を勝たせる）。増分しないと、旧チケットを持つ
  クライアントの ③ が**新しい `storageKey` に対して確定してしまう** —— 上のとおり ③ は版で割り込みを
  判定するので、版が動かないと旧チケットと新チケットが区別できない。

### 6.3 認可（`src/authorization.ts`）

`actionValues` に `file:read` / `file:write` を追加し、`rolePermissions` を tasks と同じ形にする。

```ts
member: ['task:read', 'file:read'],
admin:  ['task:read', 'task:write', 'file:read', 'file:write'],
```

各ルートに `auth({ action: 'file:read' | 'file:write' })` を差す。**`new Hono<AppEnv>()` の型引数は書かない**
（付け忘れを型で検出させるため）。member にアップロードを許すかは §13-1。

### 6.4 監査ログ（`src/audit.ts`）

[`docs/specs/logs.md`](../specs/logs.md) の 2 つの方針（GET は記録しない / 本文は記録しない）に対する
**意図的な例外を 2 つ置く。根拠は [ADR 0008](../adr/0008-file-audit-log-exceptions.md)**（ここでは再説しない）。

- `auditActionValues` に追加する: `file.created` / `file.uploaded` / `file.renamed` / `file.moved` /
  `file.deleted` / **`file.url_issued`**。
- **`file.url_issued` を記録するのは `disposition=attachment` のときだけ**（inline プレビューは記録しない）。
- `detail` にはファイル名と `parentId` を載せる。**フルパス・presigned URL・ファイルの中身は載せない。**
- `file.renamed` / `file.moved` の判別はルート層が旧値との比較で決める（§3.4）。

例外を作った側の責任として、logs.md 本体と `apps/backend/CLAUDE.md` に追記する（§11）。

### 6.5 フォルダ削除の部分失敗

`parentId` 方式（[ADR 0007](../adr/0007-file-tree-parent-id.md)）とコピーのスコープ外し（§1）により、
**複数行に跨る操作はフォルダ削除だけ**になった。リネームも移動も 1 行の CAS で終わる。

フォルダ削除は子孫ぶんの行削除 + `deleteObjects` を伴い、原子的に扱えない（S3 にトランザクションは無く、
DSQL のトランザクションも S3 には及ばない）。

- **子孫は再帰 CTE で集め、1 トランザクションで消す。** `parent_id` を下へ辿る。
  **この「子孫を全部書く」ことに §6.6 の孤児防止が乗っている** —— 削除を分割・非同期化すると、
  削除対象へ流入する作成・移動と書き込み集合が重ならなくなり、保証が消える。
- **件数の上限を持つ。** 子孫が N 件（初期値 500 程度）を超える削除は **400 で断る**。API Gateway の
  29 秒タイムアウトと DSQL のトランザクション行数上限（§13-2）の両方に効く。**上限に当たるのは削除だけ**
  なので、「大きいフォルダは名前も変えられない」という機能の欠落は起きない。
- **S3 より先に DB 行を消す。** 逆にすると「実体が無いのに一覧に出る行」が残る。S3 側が失敗しても残るのは
  孤児オブジェクトだけで、ユーザーからは正常に見える（掃除は §13-3 と同じカテゴリ）。

### 6.6 ツリーの不変条件を並行時にも守る

`expectedVersion` の CAS は**同じ行**への lost update しか防がない。ツリーには**別々の行への書き込みが
組み合わさって壊れる**不変条件が 2 つある（並行するフォルダ移動 2 本による**循環**と、フォルダ削除と
削除対象サブツリーへの作成・移動が競合したときの**孤児行**）。**どちらも書き込み集合を意図的に重ねて
DSQL の OCC に拾わせる**という決定が [ADR 0007](../adr/0007-file-tree-parent-id.md)「結果」にある。
実装が従う規則は 3 つ:

- **行を親の下に置く書き込み（作成・移動先）は、その親フォルダ行の版も同一トランザクションで増分する。**
- **リネーム（`parentId` が変わらない）と削除は追加の増分が要らない** —— 対象行そのものを書くので、
  競合すれば同じ行で衝突する。
- **OCC abort（`OC001`）は 409 に倒す。** repo の境界で `err({ type: 'conflict' })` に写し、ルート層が 409 に
  する。フロントは既に 409 で当該フォルダを再取得する（§9.2）。**リトライは入れない。**

`OC001` の扱いは他テーブルにも効く一般則なので、実装したら
[`docs/specs/optimistic-lock.md`](../specs/optimistic-lock.md) に追記する（§11）。現状の同ドキュメントは
CAS 不一致しか扱っておらず、**この経路の記述が無い**。

## 7. IaC（`apps/iac`）

`src/stacks/web/files.ts` に `Files` construct を新設する。

- **S3 バケット** —— `BlockPublicAccess.BLOCK_ALL` / `BucketEncryption.S3_MANAGED` / `enforceSSL: true` /
  prod は `RETAIN`、それ以外は `DESTROY` + `autoDeleteObjects`（`Cdn` の `siteBucket` と同じ形）。
- **CORS** —— `allowedOrigins: [cdn.appUrl]` / `allowedMethods: [PUT, GET, HEAD]` / `allowedHeaders: ['*']` /
  `exposedHeaders: ['ETag']`。
- **ライフサイクル** —— 未完了マルチパートアップロードを 7 日で中止する（今回は使わないが、将来の保険と
  課金事故の防止として最初から入れる）。
- Lambda への `grantReadWrite` と環境変数 `S3_BUCKET` の注入。

**`WebStack` の組み立て順**は `Api → Cdn → Cognito → Files → api.addEnvironment(...) → api.addRoutes()`。
CORS の `allowedOrigins` に `cdn.appUrl` が要るため `Files` は `Cdn` の後。`CfnOutput` は使わず、
construct のプロパティで受け渡す。

### 7.1 「同一オリジンだから CORS は無い」という前提が 1 箇所だけ崩れる

`apps/backend/src/app.ts` には「SPA と BFF は常に同一オリジンで配信されるため CORS 自体が発生しない」と
書いてある。**ブラウザ → S3 の直 PUT はこのアプリで最初のクロスオリジンリクエストになる。**

ただし**崩れるのは S3 側だけ**で、BFF は同一オリジンのまま（プリフライトが飛ぶのは S3 のホスト）。
**`apps/backend` に CORS ミドルウェアを足してはいけない。** この区別を `app.ts` のコメントに追記する。

（CloudFront に `/files/*` behavior を足して S3 を同一オリジンに寄せれば CORS 設定は消えるが、OAC 越しの
PUT と presigned URL の署名（Host を含む）を両立させる配線が重い。同一オリジン化の利点は
[ADR 0003](../adr/0003-presign-signature-in-url.md) が signed cookie の代案として検討済みで、そこでも
決め手にならなかった。）

## 8. ローカル開発 —— Garage

[Garage](https://garagehq.deuxfleurs.fr/) を `docker-compose.yml` に足す。選定の根拠・代案・今回使う API の
対応状況は [ADR 0006](../adr/0006-garage-for-local-s3.md)（同 ADR がセットアップ手順をここへ委ねている）。

### 8.1 セットアップ上の注意（cookbook をそのまま写さない）

公式 cookbook の「real-world」設定は**マルチノードのクラスタ向け**なので、そのままコピーすると動かない。

1. **`replication_factor = 1`** にする（cookbook の例は `3`。単一ノードでは 3 だとレイアウトが適用できない）。
2. `--network host` は使わず、compose の通常のポートマップにする。S3 API は `3900`、RPC は `3901`。
   `rpc_public_addr` はコンテナ内から自分を指せる値にする。
3. 起動後に**ブートストラップが要る**（`layout assign` → `layout apply` → キー → バケット → CORS）。
   既存の `dynamodb-init` と同じ**ワンショット init コンテナ**で吸収する（設定ファイルは
   ルート `CLAUDE.md` の規約どおり `docker/garage/` に置く）。
4. `garage key create` はランダムなキーを生成するので `.env.example` に固定値を書けない。
   **`garage key import` で固定のアクセスキー / シークレットを流し込む**（dev 専用と分かる値にする）。
5. CORS は `garage bucket` サブコマンドではなく S3 API で入れる（`aws s3api put-bucket-cors --endpoint-url ...`）。
   init コンテナには既に compose で使っている `amazon/aws-cli` イメージを使う。
6. **管理 UI は無い**（MinIO Console 相当が存在しない）。中身の確認は
   `aws s3 ls --endpoint-url http://localhost:3900` で行う。

### 8.2 presigned URL のホストを一致させる

presigned URL は**署名に Host が含まれる**ので、BFF（Node）が署名に使うエンドポイントと、ブラウザが
アクセスするエンドポイントが一致していなければならない。compose のポートマップにより
**両方から `http://localhost:3900` で到達できる**ようにし、`S3_ENDPOINT` にはその値を入れる
（コンテナ名 `http://garage:3900` を使うとブラウザから引けず署名も食い違う）。

## 9. フロントエンド（FSD）

### 9.1 配置

| レイヤ     | スライス                                             | 中身                                                                 |
| ---------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| `app`      | `routes/_admin.files.tsx`                            | 薄いルート。`pages/files` を遅延ロードで描画するだけ                 |
| `pages`    | `files`                                              | `h-full` のページシェル。`widgets/file-manager` を置く               |
| `widgets`  | `file-manager`                                       | SVAR `Filemanager` のラップ。**api の intercept 配線をここに閉じる** |
| `features` | `upload-file` / `download-file` / `manage-file-node` | 各操作の mutation                                                    |
| `entities` | `file-node`                                          | RPC 由来の型・query key・一覧 / 検索の fetch                         |

- 既存の `/tasks`・`/users` が `_admin` 配下（`AdminGuard`）なので、**一貫性のため `/files` も `_admin` 配下**に
  置く。結果として現状 member は `/files` に入れない（`file:read` は持つが画面に到達しない）。既存の
  `/tasks` と同じ状況なので、この計画では変えない。
- **intercept ハンドラを `widgets` に置く理由**: SVAR は全アクションが単一の `api` オブジェクトに集まる構造で、
  features に割ると `api` の参照が各所へ散る。`widgets/file-manager/model/` に配線を集約し、**実際の
  ミューテーションは `features/*` の hook を呼ぶ**（`widgets → features` は下向きなので steiger も通る）。
- 型は `InferRequestType` / `InferResponseType` で RPC から導出する。backend の zod スキーマは import しない。

### 9.2 表示状態の単一の源は widget のストアにする

**ツリーの表示状態は widget のストアだけが持ち、TanStack Query は使わない**
（[ADR 0001](../adr/0001-svar-file-manager.md)）。

- 初回と `request-data`（遅延読み込み）で `GET /files` を叩き、`api.exec('provide-data', { id, data })` で流し込む。
- **成功時はレスポンスの `meta.version` をストアの当該要素へ書き戻す**（§9.3）。widget は名前と位置を自前で
  更新するが**版は知らない**ので、放置すると次の操作が stale な `expectedVersion` を送る。
- **フォルダの rename / move でもサブツリーの取り直しは要らない。** `parentId` 方式では子孫の行が一切
  変わらないため（[ADR 0007](../adr/0007-file-tree-parent-id.md)）、版も stale にならない。
  widget は自分のストア上でパス id を付け替えるので、そこも整合する。
- **失敗時は当該フォルダを `request-data` で取り直す**（楽観的更新のロールバックを自前で書かない）。

### 9.3 uuid と版をどう運ぶか

**サーバはパスを知らず、widget は uuid を知らない。** その差を埋めるのがこの層の仕事。

1. `GET /files` のレスポンスを `IEntity[]` に写すとき、**`uuid` と `version` を追加プロパティとして各要素に
   載せる**（`IEntity` は `[key: string]: any` を許す）。widget に見せる `id` は、**開いているフォルダの
   パス（`request-data` が渡してきた `id`）に `name` を連結して組み立てる**。
2. **`request-data` は `api.getFile(id)` で要素の `uuid` を読み、`GET /files?parentId=<uuid>` を呼ぶ。**
   クライアントは開こうとしている行を直前の一覧で既に持っているので、**「パス → 行」の解決は起きない**。
   ルート（`'/'`）だけは widget が内部生成して要素が無いので、`parentId` を省略して呼ぶ（唯一の特例）。
3. ミューテーションも同じく `api.getFile(id).uuid` で対象を、移動先フォルダの要素から `parentId` を取る。
4. `PUT /files/:id` には要素の `version` を `expectedVersion` として詰める。
5. **成功したら、レスポンスの `meta.version` をストアの当該要素へ書き戻す。** これを抜くと、
   **同じファイルを 2 回続けてリネームしただけで 2 回目が必ず 409** になり、しかも次項の
   「他の人が変更しました」という誤報になる（誰も競合していない）。
6. **409 が返ったら**「他の人が変更しました」と伝え、当該フォルダを `request-data` で再取得する
   （現在版はサーバから返さない規約なので、再取得が唯一の回復手段）。

### 9.4 各アクションの配線

| widget のアクション                  | 配線                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| `request-data`                       | 要素の uuid を引いて `GET /files?parentId=` → `provide-data`（ルートは省略）   |
| `create-file`（`ev.file.file` あり） | intercept して §6.2 の 3 段を実行                                              |
| `create-file`（`ev.file.file` なし） | `POST /files`（フォルダ作成）                                                  |
| `rename-file` / `move-files`         | `PUT /files/:id`（複数選択は N 回。原子的でない —— §6）                        |
| `copy-files` / paste                 | **`menuOptions` でメニューから落とす**（初期スコープ外。§1・§13-8）            |
| `delete-files`                       | `DELETE /files/:id`（複数選択は N 回）                                         |
| `download-file`                      | `GET /files/:id/content?disposition=attachment` → 返った URL へ遷移            |
| `open-file`                          | 同上。**画像など安全な content-type だけ `inline`、それ以外は `attachment`**   |
| `filter-files`                       | intercept して `GET /files/search?q=` → `set-mode` + `provide-data`            |
| `previews(file, w, h)`               | 画像拡張子のときだけ `GET /files/:id/content?disposition=inline` の URL を返す |
| `icons`                              | `"simple"` 固定（外部 CDN を引かせない）                                       |

**プレビュー URL の TTL に注意**: presigned GET は 60 秒なので、`previews()` が返す URL は長時間表示される
カードでは期限切れになる。まずは**再描画のたびに発行し直す**割り切りで進め、リクエストが多すぎるようなら
プレビュー用だけ TTL を延ばす。inline プレビューの発行は監査しない（§6.4）。

**inline で開けるのは content-type のホワイトリスト内だけにする。** HTML を上げて inline で開かせると
S3（presign）オリジンでスクリプトが動く。セッション Cookie（`__Host-sid`）はアプリオリジンに紐づくので
届かず実害は小さいが、信頼境界は明示しておく。ホワイトリスト外は `attachment` に倒す。

**この判断の門番はサーバ**（§6.1）。ここフロント側の分岐は、無駄な往復を避けるための UX 最適化であって
security boundary ではない —— ホワイトリストの真実の源はサーバに置き、両方に別々の定義を持たせない。

### 9.5 アップロード進捗

SVAR にアップロード進捗を出す口が無い。かつ **`fetch` は upload progress を出せない**ので、進捗を取るなら
`XMLHttpRequest` の `upload.onprogress` が要る。初期リリースは**進捗なし**（開始と完了をトーストで出すだけ）で
割り切る（§13-4）。

### 9.6 サイドメニュー

`widgets/app-sidebar/ui/app-sidebar.tsx` の `navItems` に `{ title: 'ファイル', to: '/files', icon: Folder }`
を足す（`lucide-react` の `Folder`）。

## 10. 実装ステップ

| Phase | 内容                                                                                                                                                        |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `docker-compose.yml` に Garage + init コンテナ、`docker/garage/`、`.env.example` を追加。`aws s3` で疎通確認                                                |
| 1     | `packages/object-storage` を新設（presign / head / delete）                                                                                                 |
| 2     | `packages/db` に `file_nodes` を追加 → `pnpm db:generate` → DSQL 互換を目視確認 → `pnpm db:migrate`                                                         |
| 3     | `apps/backend`: `entities/file-node.ts` → `repositories/file-node-db-repo.ts` → `wire/file-node.ts` → 8 ルート → `authorization.ts` / `audit.ts` / `app.ts` |
| 4     | `apps/frontend`: `@svar-ui/react-filemanager` 導入 → `entities/file-node` → `features/*` → `widgets/file-manager` → `pages/files` → ルート → サイドメニュー |
| 5     | `apps/iac`: `Files` construct + CORS + `WebStack` の配線 + `README.md` 更新                                                                                 |
| 6     | ドキュメント転記（§11）                                                                                                                                     |

各 Phase の終わりにルートから `pnpm lint` / `pnpm format:check` / `pnpm typecheck` / `pnpm test` を通す
（Phase 4 の後は `pnpm steiger` も）。

### 10.1 テスト

- **backend** —— `backend-testing` skill に従う。ルートのハンドラテストは既存同様 PGlite に差し替え、
  **`@icasu/object-storage` はテストダブルに差し替える**（実 S3 も Garage も叩かない）。
  最低限のケース: 一覧のフォルダ絞り込み（`parentId`・ルート省略の両方）/ 名前重複 409 /
  `name` の不正入力（`/` や `..`）の 400 / **存在しない `parentId` への作成 / 移動が 404** /
  **ルート行への PUT / DELETE が 400** /
  アップロード 3 段（HeadObject 空 → 409・実サイズでの上書き・**`ready` の行への再確定が 409**）/
  **`pending` 行がある名前への再アップロードが成功し、版が増分される** /
  **再利用後に旧チケットの版で ③ を叩いても 409 になり、行が消えない**（§6.2）/
  **上限超えの `size` / 不正な `contentType` での `POST /files` が 400**（§6.1）/
  **ホワイトリスト外の `content_type` に `disposition=inline` を要求しても `attachment` になる**（§6.1）/
  PUT の版不一致 409 /
  **フォルダのリネーム・移動が子孫の行を一切変更しない**（`updated_at` / `version` が動かないこと）/
  **自分の子孫への移動が拒否される** /
  **作成・移動先の親フォルダ行の版が増分され、リネーム（親が変わらない）では動かない**（§6.6。
  **競合そのものは PGlite では再現できない** —— OCC が無いので、検証できるのは「書き込み集合に親行が
  入っていること」まで）/
  フォルダ削除で子孫が消える / **上限件数超えの削除が 400** /
  検索がヒットに正しいパスを付ける / member が `file:write` で 403。
- **ドメイン** —— DB 無しの純粋なテスト。`markUploaded` が `PendingFile` を `ReadyFile` にすること
  （`ready` からの二重確定は**型で不可能**になったのでテストしない。ルートのハンドラテストで 409 を見る）、
  **`relocateFolder` が `ancestorIds` に自分が含まれる移動と自分自身への移動を `err({ type: 'cyclic-move' })`
  で拒む**こと（および正当な移動・リネームが通ること）。
- **repo の parse** —— `rowToFileNode`（§3.5）が `kind` / `status` の各組み合わせを正しい直和の枝に写し、
  `check` 制約をすり抜けた不整合な行（例: `kind='file'` で `storage_key` が null）を `err` にすること。
- **frontend** —— intercept 配線を単体で検証する（`api` を偽物にしてブリッジ関数だけを叩く。SVAR widget 自体の
  レンダリングテストは費用対効果が悪い）。**パス id の組み立てと uuid の運搬**（`request-data` が
  正しい `parentId` を引くこと・ルートで省略すること）・**版の詰め込みと成功時の書き戻し**
  （連続 2 回のリネームがどちらも成功すること）・409 での再取得。

## 11. ドキュメント転記（Phase 6）

実装が固まったら、**現実に一致した記述として**以下へ転記する（この計画には将来設計を残さない）。

**根拠は ADR にあるので specs へ書き写さない。** specs は「今どうなっているか」だけを書き、なぜそう決めたかは
ADR へリンクする（`docs/adr/README.md` の使い分け）。

- `docs/specs/file-storage.md`（新規） —— ツリーとストレージの**現在の仕組み**の全体像
  （`parentId` によるツリー・アップロードの 3 段・pending/ready のライフサイクル・CORS 境界・
  **ルート行が `created_by` の参照整合性の唯一の例外であること**）。ADR 0002・0003・0005・0007 へリンクする。
- `docs/specs/optimistic-lock.md` —— **`OC001`（OCC abort）を 409 に写す経路**と、
  **「行を親の下に置く書き込みは親の版も増分する」**（§6.6）。現状は CAS 不一致しか扱っておらず、
  どちらも他テーブルに効く一般則なので specs に置く。
- `docs/specs/logs.md` —— 「読み取り（GET）は記録しない」「本文は記録しない」に対する 2 つの例外
  （`file.url_issued` / `detail` のファイル名。§6.4）。**例外を作った側が本体の表に追記する**、
  さもないと logs.md の表と実装が食い違う。**理由は書き写さず
  [ADR 0008](../adr/0008-file-audit-log-exceptions.md) へリンクする。**
- `apps/backend/CLAUDE.md` —— ファイル API のルール。**logs.md の方針に対する 2 つの例外**を規則として
  書く（理由は [ADR 0008](../adr/0008-file-audit-log-exceptions.md) へリンク）。加えて
  **「1 テーブルを判別可能ユニオンのドメインへ写す」パターン**（判別子ごとに型を割り、nullable は repo の
  parse で殺す。§3.1・§3.5）を書く —— 他のテーブルにも効く一般則で、`file_nodes` 固有の話ではない。
- `packages/db/CLAUDE.md` —— 表に `file_nodes` を追記。**ルート行をマイグレーションで投入する形**
  （DDL と DML を別の文に置く）は他テーブルでも使えるので、パターンとして書く。
- `apps/frontend/CLAUDE.md` —— SVAR widget のストアを単一の源にする方針、**uuid と版の運び方**
  （サーバはパスを知らず widget は uuid を知らない、という非対称の埋め方）。
- `apps/iac/CLAUDE.md` / `apps/iac/README.md` —— `Files` construct と CORS。
- ルート `CLAUDE.md` —— パッケージ表に `@icasu/object-storage` を追記。
- `README.md` —— Garage の起動手順。
- `docs/adr/README.md` —— 実装中に §13 の未決事項を判断したら、**それが「覆すと痛い」決定なら ADR を追加**
  して一覧に足す（規約は同 README）。

**1 ファイル 200 行未満**を守る。`CLAUDE.md` には「何をすべきか」だけ残し、**根拠は ADR へリンクする**。

## 12. 設計監査

この計画は AWS 構成・Backend API 契約・ER・ドメインモデル・5 パッケージ、いずれにも該当する。
**Phase 3 の設計が固まった時点と、各 Phase のコミット前に `design-auditor` を通す**（監査は read-only なので
指摘の反映は実装側が行う）。

## 13. 未決事項（実装前 / 実装中に判断が要る）

1. **member に `file:write` を与えるか。** 既定は tasks と同じ「admin のみ書き込み」。共有ドライブとしては
   member も書けた方が自然なので、`authorization.ts` の 1 行で切り替えられることを確認しておく。
2. **フォルダ削除と DSQL のトランザクション行数上限。** [ADR 0007](../adr/0007-file-tree-parent-id.md) と
   コピーのスコープ外しにより、**子孫を一括で触るのは削除だけ**になった（リネーム / 移動は 1 行）。
   深いツリーで上限（3,000 行程度・要確認）に当たるので、§6.5 の N を**実測した上限に合わせて決める**。
   ローカル Postgres では顕在化しないので、**必ず DSQL で確認する**。
3. **`pending` 行と孤児 S3 オブジェクトの掃除。** 当面は一覧から除外して放置する。溜まるようなら
   「24 時間以上 `pending` の行と対応オブジェクトを消す」定期ジョブを別計画で起こす。
4. **アップロード進捗 UI。** SVAR に口が無い（§9.5）。必要なら `XMLHttpRequest` + 自前のオーバーレイ。
5. **検索の索引。** `name` の部分一致はフルスキャン。件数が増えたら前方一致に限定するか
   `pg_trgm` 相当を検討する（**DSQL の拡張サポートは要確認**）。
6. **Garage が `response-content-disposition` クエリを解するか未確認**
   （[ADR 0006](../adr/0006-garage-for-local-s3.md)）。実装時に実測し、非対応なら影響（ローカルでリネーム後に
   ダウンロードしたときの名前だけ）を `README.md` に注記する。
7. **100MB を超える要求が出たらマルチパート**（[ADR 0002](../adr/0002-presigned-direct-s3-transfer.md) の
   「見直す条件」）。`POST /files` → パートごとの presign → complete で endpoint が 2 つ増え、中断・再開も
   設計に入るので、別計画として起こす。
8. **コピーを足すか。** 初期スコープから外した（§1）。足すなら `POST /files/:id/copy` を新設し、
   「行を `pending` で作る → CopyObject → `ready` にする」で部分失敗を孤児カテゴリに合流させ、
   件数上限を削除と共有する。**endpoint を 1 本足すだけで済む形にはしてあるので、後付けは安い。**
9. **複数選択の移動 / 削除が原子的でない**（§6）。一部だけ実行された状態が残りうる。設計の単純さを
   優先した意図的な割り切りだが、ユーザーから苦情が出たらバルク endpoint を検討する。

## 14. 受け入れ条件

- [ ] `docker compose up --wait` の後、`aws s3 ls --endpoint-url http://localhost:3900` でバケットが見え、
      CORS 設定が入っている。
- [ ] `file_nodes` のマイグレーションが生成・適用でき、DSQL 互換（`CREATE TYPE` / FK を含まず、
      `UNIQUE` が `CREATE TABLE` 内にある）。
- [ ] ローカルで 10MB 超のファイルをアップロードでき、**ブラウザの Network タブで PUT の宛先が
      BFF ではなく S3（Garage）である**ことを確認できる。
- [ ] アップロード後にダウンロードでき、**元のファイル名**で保存される。
- [ ] フォルダを作成・リネーム・移動・削除でき、リネーム後もフォルダを開くと中身が正しく見える。
- [ ] **子孫を数百件持つフォルダをリネーム・移動できる**（件数上限に当たらない）。
- [ ] **フォルダのリネーム / 移動で子孫の行が 1 行も変更されない**（`updated_at` / `version` が動かない）。
- [ ] フォルダのリネーム / 移動で **S3 に対する API 呼び出しが発生しない**（DB のみで完結する）。
- [ ] **同じファイルを続けて 2 回リネームでき、2 回目が 409 にならない**（版の書き戻しが効いている）。
- [ ] **フォルダを自分自身・自分の子孫の下へ移動しようとすると拒否される**（ツリーが壊れない）。
- [ ] **アップロードを途中で中断した後、同じ名前で上げ直せる**（見えない `pending` 行が塞がない）。
      **上げ直しで行の版が増分され、中断した側の古い版で確定を試みても行が消えない**（§6.2）。
- [ ] **存在しない `parentId` を指定した作成 / 移動が 404 になる**（到達不能な孤児行ができない）。
- [ ] **作成・移動で移動先の親フォルダ行の版が増分されている**（§6.6。並行時の循環・孤児を OCC に
      拾わせるための書き込み。リネームでは動かない）。
- [ ] **上限（100MB）を超える `size` を申告した `POST /files` が 400 になり、presigned URL が発行されない。**
- [ ] **HTML ファイルに `disposition=inline` を要求しても、サーバが `attachment` に倒す**
      （フロントを迂回して RPC を直接叩いても同じ）。
- [ ] **ルート直下に同名のファイルを 2 つ作れない**（ルート行方式で unique が効いている）。
- [ ] 同一フォルダ内の名前重複が 409 になり、widget のツリーが再同期される。
- [ ] `name` に `..` や `/` を混ぜた入力が 400 で弾かれる。
- [ ] widget のメニューから**コピー / 貼り付けが消えている**（初期スコープ外）。
- [ ] 版不一致の `PUT /files/:id` が 409 を返し、フロントが当該フォルダを再取得する。
- [ ] サーバサイド検索が、遅延読み込みで未取得のフォルダ配下のファイルも見つける。
- [ ] 画像のサムネイルが一覧に表示される。
- [ ] 監査ログに `file.uploaded` と `file.url_issued` が出て、**presigned URL 自体は含まれない**。
- [ ] `member` で `file:write` の要る操作が 403、`admin` で 200。
- [ ] ルートから `pnpm lint` / `pnpm format:check` / `pnpm typecheck` / `pnpm test` / `pnpm steiger` が緑。
- [ ] `pnpm cdk:diff` が想定どおりの差分（S3 バケット + CORS + Lambda の環境変数と IAM）だけを出す。
- [ ] §11 のドキュメント転記が完了し、各 `CLAUDE.md` が 200 行未満に収まっている。

## 15. 参照

- [`docs/adr/`](../adr/README.md) — この計画が拠って立つ決定と、その代案・見直す条件
- [SVAR React File Manager — Getting Started](https://docs.svar.dev/react/filemanager/getting_started/)
  ／ `.claude/skills/svar-react/filemanager/index.md`（widget の API とストアの詳細）
- [Garage — S3 compatibility](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/)
  ／ [Cookbook: real-world deployment](https://garagehq.deuxfleurs.fr/documentation/cookbook/real-world/)
- [`docs/specs/backend-architecture.md`](../specs/backend-architecture.md) — レイヤ設計・mini-CQRS・wire 境界
- [`docs/specs/optimistic-lock.md`](../specs/optimistic-lock.md) — `expectedVersion` と CAS
- [`docs/specs/logs.md`](../specs/logs.md) — 監査レコードの形と記録しないもの
- [`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md) — DSQL 互換ルールとマイグレーション
- [`.claude/skills/pnpm-dependencies/`](../../.claude/skills/pnpm-dependencies/) — `minimumReleaseAge` 下での依存追加
