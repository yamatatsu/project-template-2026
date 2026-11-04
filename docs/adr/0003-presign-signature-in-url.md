# ADR 0003 — presign の署名は URL クエリに持たせる

- ステータス: **採用**（2026-08-01）
- 前提: [ADR 0002](0002-presigned-direct-s3-transfer.md)（転送を S3 直結にする）

## 背景

[ADR 0002](0002-presigned-direct-s3-transfer.md) でブラウザ ⇄ S3 の直接転送を決めた。その転送を**どう認可するか**
には 2 系統ある。

- **クエリ署名（S3 presigned URL）** —— SigV4 の署名を URL のクエリ文字列に載せる。1 オブジェクト・1 メソッド・
  短命。
- **署名 Cookie（CloudFront signed cookies）** —— リソースのパスパターンと期限を含むポリシーに署名し、Cookie
  として渡す。既存の CloudFront distribution に `/files/*` behavior を足し、trusted key group を設定する。

このアプリは既にセッションを HttpOnly Cookie で運ぶ RFC 10017 の BFF パターンなので、後者は一見よく馴染む。

## 決定

**アップロード・ダウンロード・プレビューのすべてで、S3 presigned URL（クエリ署名）を使う。**
CloudFront signed cookies は採用しない。

## 理由

1. **アップロードには選択肢が無い。** S3 は Cookie 認証を持たないため、ブラウザからの直 PUT はクエリ署名
   でしか認可できない。Cookie 方式が成立するのはダウンロード経路だけなので、採ると**アップロードは
   presigned URL のまま残り、2 方式が併存する**。経路が 1 本であることの価値の方が大きい。
2. **ローカルと本番で経路が割れる。** signed cookie は CloudFront の機能で、ローカルの S3 互換ストレージ
   （[ADR 0006](0006-garage-for-local-s3.md)）には存在しない。ダウンロードだけローカルと本番で別実装になる。
   このリポは `packages/db/CLAUDE.md` で「両方で同じ経路を使う（環境差を作らない）」を明示しており、それに
   正面から反する。
3. **粒度が粗く、行レベル認可へ進めない。** signed cookie のポリシーはパスパターン単位でしか絞れない。
   現在はツリーが全員共有なので足りるが、行レベル認可
   （[`docs/plans/0000-authz-simple-rbac.md`](../plans/0000-authz-simple-rbac.md) §7）はこのテンプレートの
   既定路線であり、そこへ進んだ時点で破綻する。クエリ署名は 1 オブジェクト単位なので、認可判定をそのまま
   発行時の判定に写せる。

## 検討した代案

### CloudFront signed cookies（不採用）

実在する利点があり、捨てるのは惜しい:

- 同一オリジン（`/files/*`）で完結するので **S3 の CORS 設定が要らない**。
- 1 回の発行で配下すべてに効くので、**サムネイル N 枚に対する N 回の presign 発行が消える**。
- 署名が URL に出ないので、**ブラウザ履歴・`Referer`・アクセスログに署名が残らない**。

不採用の決め手は上記「理由」の 3 点。加えて CloudFront のキーペア（公開鍵・trusted key group・秘密鍵の
Secrets Manager 管理）という運用対象が増える。

**N+1 は Cookie 無しでも解ける** —— 一覧レスポンスに URL を畳むか、まとめて発行する endpoint を足せばよい。
これは決定打にならなかった。

### S3 の Cookie 認証（存在しない）

S3 に Cookie ベースの認証機構は無い。検討の対象にならない。

## 結果

- **TTL を短く保つことが唯一の防御になる。** presigned URL は発行後に認可を通らない bearer capability
  なので、TTL の間は URL を持つ誰でも使える。アップロード 5 分・ダウンロード 60 秒。
- **署名が URL に載る以上、ログに残さない。** 監査ログの `detail` に presigned URL 自体を書かない
  （署名がそのまま鍵になる）。発行の事実（`file.url_issued`）だけを残す。
- S3 バケットに CORS 設定が必要になる。このアプリで唯一のクロスオリジン境界。
- プレビュー画像の URL は 60 秒で切れるため、再描画のたびに発行し直す。

## 見直す条件

**大量の画像を長時間表示する画面が主要ユースケースになり、かつ行レベル認可が不要と確定したとき**に
signed cookie を再検討する。その場合もアップロードは presigned URL のまま残る前提で、2 方式併存のコストと
比べること。
