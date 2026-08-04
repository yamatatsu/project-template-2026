# ADR 0009 — ファイル用 S3 バケットは CloudFront の背後に置かない

- ステータス: **採用**（2026-08-04）
- 前提: [ADR 0002](0002-presigned-direct-s3-transfer.md)（転送を S3 直結にする）・
  [ADR 0003](0003-presign-signature-in-url.md)（署名を URL クエリに載せる）

## 背景

このアプリは単一の CloudFront distribution の背後に SPA・`/api/*`・`/auth/*` を束ねている
（`apps/iac` の `Cdn`）。ファイル実体用のバケット（`Files`）だけがその外にあり、ブラウザ → S3 の
presigned PUT/GET がこのアプリで唯一のクロスオリジン境界になっている。

ここも CloudFront の背後に入れて同一オリジンで扱えば CORS が消える。実現方法は 2 つある。

- **型 A** —— OAC で S3 を origin にし、認可も CloudFront 側（signed URL / signed cookie）へ移す。
- **型 B** —— OAC を使わず素通しのプロキシにし、presign（ADR 0003）はそのまま維持する。

## 決定

**どちらも採らない。** ファイル用バケットは CloudFront の外に置き、ブラウザ ⇄ S3 のクロスオリジン
境界を残す。

## 理由

1. **型 A は ADR 0003 の再演。** OAC は CloudFront 自身が SigV4 の `Authorization` ヘッダを付けて
   origin を叩くため presign と両立しない（S3 が「Only one auth mechanism allowed」で拒む）。認可を
   signed cookie へ移すことになり、0003 が棄却した理由（アップロードは Cookie で認可できない・粒度が
   行レベル認可に届かない）にそのまま当たる。
2. **型 B の見返りが小さい。** 得られるのは preflight 1 往復と S3 側 CORS 設定の削減だけ。対価として、
   presign が署名する host とパスに CloudFront の behavior 構成が結合する（presigned URL の host 書き換えと、
   prefix を剥がす CloudFront Function が必要になり、どちらかがズレた瞬間に署名が壊れる）。
3. **キャッシュは型 B では原理的に効かない。** 署名は発行のたびに変わるので、キャッシュキーに含めれば
   ヒット率はゼロ、外せば期限切れ URL がエッジから配信されて認可が壊れる。キャッシュが効くのは型 A だけで、
   それは 0003 の見直し条件の側の話。
4. **ローカルに CloudFront は無い**（[ADR 0006](0006-garage-for-local-s3.md)）。本番だけ経路が変わり、
   本番でしか壊れない。

## 検討した代案

### 型 B —— CloudFront を素通しプロキシにする（不採用）

実在する利点があり、捨てるのは惜しい:

- **バックボーンによる高速化。** エッジでの TLS 終端と AWS バックボーン経由の転送は、大きめのファイルの
  PUT/GET に効く（S3 Transfer Acceleration に近い性質）。**3 つのうち、これだけが本物の利得**。
- 転送料金は不利にならない（S3 → CloudFront の origin fetch は無料、CloudFront に無料枠がある）。ただし
  リクエスト課金が乗るぶん差は小さく、判断を左右しない。
- CSP の `connect-src` を `'self'` に閉じられる。

不採用の決め手は、**高速化の効果が利用者とデプロイ先リージョン（`ap-northeast-1`）の距離にほぼ比例する**
こと。テンプレートの時点で利用者の地理的分布は決まっておらず、利得を測れない。測れない利得のために
上記の結合を先に払わない。

### 型 A —— OAC + CloudFront 側で認可（不採用）

presign と両立しないため、実質は ADR 0003 の signed cookie 案と同じものになる。棄却理由も同じ。

## 結果

- `Files` は CloudFront の外に留まり、CORS 設定を持ち続ける（`apps/iac/src/stacks/web/files.ts`）。
- Block Public Access は `BLOCK_ALL` のままでよい。presign は署名済みの認証リクエストであり、
  バケットポリシーを経由しない（アクセスの根拠は Lambda 実行ロールへの grant）。
- 将来ここを覆すときは、まず型 B（presign 維持）から検討する。型 A へ進むのは 0003 の見直し条件を
  満たしたときに限る。

## 見直す条件

**遠隔地からの転送が遅いという実測が出たとき**に型 B を再検討する。その際は `PriceClass`（現在 200）も
併せて見直すこと。あわせて、未検証の 2 点を実測で潰す必要がある —— presign PUT の署名対象に含まれる
`content-length` が CloudFront の origin への転送で壊れないか、100MB 級の PUT が origin timeout に耐えるか。
