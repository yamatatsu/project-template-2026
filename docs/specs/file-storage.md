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
- **循環を作らない**（並行するフォルダ移動）—— 外部キーでは防げない。次節のとおり、移動先の祖先が変わらないことに
  依存していると DB に伝えて防ぐ。

どちらの競合も、CAS ミスと同じ 409 に写す。一般則は [`optimistic-lock.md`](optimistic-lock.md) の「複数行に跨る
不変条件と OCC」と「DSQL の OCC abort」。作成と移動では親フォルダの版も増分するが、上の 2 つを守るためには要らない
（残している理由は `repositories/file-node-db-repo.ts` の `addFileNode` のコメント）。

フォルダ削除は子孫を再帰 CTE で集めて 1 トランザクションで削除する。外部キーの `CASCADE` に任せないのは、件数と深さの
上限を確かめ、消す S3 のキーを集めるため。**DB を消してから S3 の実体を
消す**（逆順にすると実体の無い行が一覧に残る）。

### フォルダの移動で循環を作らない

`X` を `Y2` の下へ、`Y` を `X2` の下へ移す操作が同時に起きると、互いに違う行しか書かないので、どちらの CAS も通る
（`X2` は `X` の、`Y2` は `Y` の子）。そこで、循環の判定を 2 回行う。

1. **ルートが、トランザクションの前に**祖先を辿る。自分の子孫への移動なら 400。
2. **`saveFileNode` が、移動と同じトランザクションの中で**、祖先を 1 行ずつ `SELECT … FOR KEY SHARE` で辿り直す。1 の後に
   変わって、循環するようになったか、深さの上限（次の「走査の上限」）を超えたら 409。中断の後の再試行で循環が分かったときも、ここで 409 になる。

2 の読み取りは、祖先の `parent_id` がコミットまで変わらないことを保証する。`parent_id` は `unique(parent_id, name)` の列
なので、DSQL では「キーの列」にあたる。循環ができるには、関わる移動のうち最後にコミットするものが、ほかの移動で変わった祖先を
通る必要がある。その祖先は読んだ時点で既に変わっているか（2 で見つかる）、読んだ後に変わるか（下の表のとおり防がれる）の
どちらかなので、移動が何本組み合わさっても循環はできない。

| 環境                                  | 読んだ祖先を、ほかの移動が変えようとしたとき                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| DSQL（Repeatable Read 固定）          | 待たせず、後からコミットした側を `OC000` で中断する                                 |
| ローカルの Postgres（Read Committed） | ロックで待たせ、待った側は変更後の値を読む。互いに待てば、片方を `40P01` で中断する |

- **関係の無い書き込みとは競合しない。** `FOR KEY SHARE` どうしも、`FOR KEY SHARE` と版の増分も競合しないので、祖先を
  共有していても、直接の親が違う移動や作成は並行に成功する。直接の親が同じものどうし（ルート直下も含む）は、親の版の増分で
  競合する。ルート行は全員の祖先だが、動かず名前も変わらないので、祖先としては読まない。
- **祖先の名前の変更とは競合する。** `name` もキーの列なので、DSQL では、祖先の名前の変更とその下へのフォルダの移動が
  重なると、循環しなくても片方が 409 になる。やり直せば成功する。避けるには祖先の移動だけを見分ける仕組みが要るので、
  受け入れる。
- **ファイルの移動と、フォルダの名前だけの変更では辿らない。** 循環を作らない。

祖先の版を増分する方法を採らないのは、ルート行まで全員が書くことになり、ツリー全体の書き込みが直列になるため。1 つの
再帰 CTE で辿らないのは、Postgres が再帰クエリの中の `FOR KEY SHARE` に対応していないため。DSQL がどの形の `SELECT` で
`FOR KEY SHARE` を使えるかは公式ドキュメントに書かれていないので、
[AWS のブログ](https://aws.amazon.com/blogs/database/concurrency-control-in-amazon-aurora-dsql/)に（`FOR UPDATE` で）例のある
「主キーの等値で 1 行」だけを使う。

実際の DSQL では確かめていない。競合の組み合わせは
[公式ドキュメントの表](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/working-with-concurrency-control.html)による。

## 走査の上限 —— 作れる木は必ず消せる

木の走査（祖先辿り・サブツリー収集）はすべて有界にする。**超えたときは一切書き込まずに 400** で
断る（部分的に処理して成功を返さない）。ただし、ルートの確認の後に移動先が深くなって超えた移動は、ほかの割り込みと同じ
409 にする。上限値と、**作成できた木は必ず削除できる**を保つための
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
| `apps/backend/src/repositories/file-node-db-repo.ts` | 永続化・CAS・循環の防止・サブツリー削除         |
| `apps/backend/src/wire/file-node.ts`                 | 入力検証・レスポンス整形・inline ホワイトリスト |
| `apps/backend/src/routes/files.*.ts`                 | 7 エンドポイント                                |
| `packages/object-storage/src/index.ts`               | presign・`HeadObject`・`DeleteObjects`          |
| `apps/frontend/src/widgets/file-manager/`            | SVAR File Manager の intercept 配線             |
| `apps/iac/src/stacks/web/files.ts`                   | ファイル用 S3 バケット + CORS                   |
