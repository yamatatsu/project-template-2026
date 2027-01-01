# ファイルストレージ設計

このドキュメントは、ファイル管理機能（`file_nodes` テーブル・`@icasu/object-storage`・
`apps/backend` の `files.*` ルート・`apps/frontend` の `/files`）が**今どういう仕組みで動いているか**
を人が読んで理解するための設計書。**複数のファイルに跨る約束だけ**を書き、1 ファイルに閉じる理由は
そのコードのコメントに置く（両方に書くと drift する）。**このドキュメントとコードが食い違ったら
コードが正**。日々の作業ルールは [`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)
「ファイル管理」に置く。

なぜこの形なのか（検討した代案と棄却理由）は ADR を参照する。
[0001](../adr/0001-svar-file-manager.md)（SVAR File Manager の採用）・
[0002](../adr/0002-presigned-direct-s3-transfer.md)（presigned URL 直結）・
[0003](../adr/0003-presign-signature-in-url.md)（署名を URL クエリに載せる）・
[0005](../adr/0005-object-storage-package.md)（`@icasu/object-storage` への切り出し）・
[0007](../adr/0007-file-tree-parent-id.md)（`parentId` によるツリー表現）・
[0008](../adr/0008-file-audit-log-exceptions.md)（監査ログの例外）・
[0009](../adr/0009-files-bucket-outside-cloudfront.md)（ファイル用バケットを CloudFront の外に置く）。

## ツリーの表現 —— `parentId` 参照

`file_nodes` は 1 テーブルで、ファイルとフォルダを `kind`（`'file' | 'folder'`）で判別する。各行は
親フォルダの uuid（`parentId`）と `name` だけを持ち、**パス列を持たない**。この選択がパッケージを
跨いで効いてくる:

- **サーバはパスを知らない**。リネーム・移動は 1 行の UPDATE で完結し、子孫の行には触れない。
  S3 のオブジェクトキーも論理位置から独立させる（`files/{uuid}/{sanitized-name}`）。
- **パスが現れるのは検索のヒットだけ**（`GET /files/search`）。ここだけ祖先を再帰 CTE で辿って
  組み立てる。それ以外でパスが要る場面（画面のパンくず等）はフロントが自分で組む。
- `unique(parent_id, name)` が「同じフォルダに同名は作れない」を file・folder を跨いで担保する。

ルートは固定 uuid（`ROOT_FILE_NODE_ID`）を持つ実体行で、マイグレーションで投入する。この行の制約
（`entities/file-node.ts` と `packages/db/src/schema.ts` に同じリテラルを複製している負債・
`created_by` がこの行だけ null になる事情）は `packages/db/src/schema.ts` のコメントにある。
ルート行は一覧・検索・書き込みの対象から常に除外する。

### ルートの uuid をクライアントへ配る

クライアントは「どのフォルダを操作しているか」を常に uuid で表すが、ルートだけは一覧・検索から
除外される＝**その行を一度も受け取らない**ため、自力で uuid を知れない。そこで `GET /me` が
`rootFileNodeId` を返し、クライアントはこれをツリーの入口として使う。

固定値をクライアントに焼き込む形は採らない。定義源が増えるうえ、ルートが 1 つであることが
クライアントの前提になってしまう（将来ルートをユーザー／グループ単位に分けるなら、`GET /me` が
返す値が変わるだけで済む形にしておく）。

## 認可 —— ツリーは全員で読み書きする

ファイル機能は **member にも全面的に公開する**。`file:read`（一覧・検索・content URL 発行）と
`file:write`（作成・アップロード確定・リネーム/移動・削除）を member と admin の両方が持つ
（`apps/backend/src/authorization.ts` が単一定義源）。ツリーは全員共有の 1 本で行レベル認可を持たない
以上、閲覧できる相手に編集を許さない理由が無い。

フロントは `file:write` を持たないユーザーに対して `/files` の widget を read-only で描く。これは
**UX であって門番ではない** —— 実際に拒むのはサーバ側 RBAC の 403 で、フロントに二重の判定を
持たせない。SVAR の `readonly` はメニュー項目と「Add New」ボタンしか落とさず、ドラッグ＆ドロップの
アップロード領域は残るため、`widgets/file-manager` は readonly のとき書き込みアクションの intercept を
キャンセルに差し替える（拒否されると分かっている要求を送らないため）。

現在の role 構成では両者とも `file:write` を持つので、この read-only 経路は将来 `file:write` を
持たない role が増えたときに効く。

## ドメインの直和（`kind` / `status`）

ドメイン型は `Folder` / `PendingFile` / `ReadyFile` の直和（`apps/backend/src/entities/file-node.ts`）。
1 テーブルに寄せた代償である DB 行の nullable（`storage_key` / `size` / `content_type`）は repo の
境界（`rowToFileNode`）で 1 回だけ parse し、ドメイン・wire には伝播させない（規約は
[`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)「書き込み系」）。

## アップロードの 3 段

バイトは API を経由しない（presigned URL でブラウザ ⇄ S3 を直結）。この機能で唯一、フロント・
backend の 2 endpoint・S3 に跨る手順になる。

1. `POST /files`（`kind: 'file'`）—— 行を `status='pending'` で作成し、`storageKey` を採番して
   presigned PUT を発行する。
2. ブラウザ → S3 へ直接 PUT する（API は経由しない）。
3. `POST /files/:id/uploaded` —— `HeadObject` で実在と実バイト数を確認し、`status='ready'` に
   確定する。

各段の内側の判断（② が失敗したまま ③ に来たときの後始末・同じ `(parentId, name)` に `pending` 行が
残っていたときの再利用・`size` にクライアントの申告を使わない理由）は `routes/files.post.ts`・
`routes/files.$fileId.uploaded.post.ts`・`repositories/file-node-db-repo.ts` のコメントに置く。

## 並行制御

`file_nodes` は親子関係を持つため、`expectedVersion` の CAS（＝同じ行への lost update）だけでは
守れない不変条件がある。

- **孤児行を作らない**（フォルダ削除と、削除対象サブツリーへの作成・移動の競合）—— `parent_id` の外部キーが防ぐ。
- **循環を作らない**（並行するフォルダ移動 2 本）—— 外部キーでは防げない。親の行の版を意図的に増分して、DSQL の
  OCC に拾わせる。

どちらの競合も、CAS ミスと同じ 409 に写す。一般則は [`optimistic-lock.md`](optimistic-lock.md) の「複数行に跨る
不変条件と OCC」と「DSQL の OCC abort」。どの操作でどの行を増分するかは `repositories/file-node-db-repo.ts`（`addFileNode` /
`saveFileNode`）のコメント。

フォルダ削除は子孫を再帰 CTE で集めて 1 トランザクションで削除する。外部キーの `CASCADE` に任せないのは、件数と深さの
上限を確かめ、消す S3 のキーを集めるため。**DB を消してから S3 の実体を
消す**（逆順にすると実体の無い行が一覧に残る）。

## 走査の上限 —— 作れる木は必ず消せる

木の走査（祖先辿り・サブツリー収集）はすべて有界にする。**超えたときは一切書き込まずに 400** で
断る（部分的に処理して成功を返さない）。上限値と、**作成できた木は必ず削除できる**を保つための
上限どうしの関係は `apps/backend/src/repositories/file-node-limits.ts` に集約している（片方だけを
動かさない）。

## CORS 境界

ブラウザ → S3 の presigned PUT/GET は、このアプリで唯一のクロスオリジンリクエストになる。API は
同一オリジンのままなので、`apps/backend` に CORS ミドルウェアは足さない。S3 バケット側の CORS は
`apps/iac` の `Files` construct が設定する。

ファイル用バケットは CloudFront の背後に置かない（＝この境界を同一オリジン化しない）。理由は
[ADR 0009](../adr/0009-files-bucket-outside-cloudfront.md)。

## 監査ログ

`file.*` のイベントと、「GET は記録しない」「本文は記録しない」に対する 2 つの例外（`file.url_issued`・
`detail` に載せる値）は [`logs.md`](logs.md)。根拠は [ADR 0008](../adr/0008-file-audit-log-exceptions.md)。

## 関連ファイル

| ファイル                                             | 役割                                            |
| ---------------------------------------------------- | ----------------------------------------------- |
| `packages/db/src/schema.ts`                          | `file_nodes` テーブル・`ROOT_FILE_NODE_ID`      |
| `apps/backend/src/entities/file-node.ts`             | ドメインの直和・状態遷移                        |
| `apps/backend/src/repositories/file-node-db-repo.ts` | 永続化・CAS・親版増分・サブツリー削除           |
| `apps/backend/src/wire/file-node.ts`                 | 入力検証・レスポンス整形・inline ホワイトリスト |
| `apps/backend/src/routes/files.*.ts`                 | 7 エンドポイント                                |
| `packages/object-storage/src/index.ts`               | presign・`HeadObject`・`DeleteObjects`          |
| `apps/frontend/src/widgets/file-manager/`            | SVAR File Manager の intercept 配線             |
| `apps/iac/src/stacks/web/files.ts`                   | ファイル用 S3 バケット + CORS                   |
