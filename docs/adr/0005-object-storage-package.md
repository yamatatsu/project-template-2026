# ADR 0005 — S3 アクセスは `@icasu/object-storage` に切り出す

- ステータス: **採用**（2026-08-01）
- 前提: [ADR 0002](0002-presigned-direct-s3-transfer.md)

## 背景

API から S3 を触る必要が生まれた（presigned URL の発行・`HeadObject`・`CopyObject`・`DeleteObjects`）。
置き場所の候補は 3 つ。

1. `apps/backend/src/repositories/` —— 既存の永続化層に同居させる。
2. `apps/backend/src/storage/` —— app 内の別ディレクトリ。
3. `packages/object-storage` —— 新しい内部パッケージ。

## 決定

**`packages/object-storage`（`@icasu/object-storage`）として切り出す。**

## 理由

1. **`@icasu/db` の `client.ts` と立ち位置が同じ。** 接続先が環境で切り替わり（ローカルは S3 互換ストレージ、
   本番は S3）、認証情報の解決を抱え、どの層からも「もう繋がっているもの」として使いたい。db が
   パッケージなのに S3 だけ app 内、という**非対称を作らない**。
2. **app 内に置くと env の直読み禁止に抵触する。** `apps/backend` は「env をアプリ内で直読みせず、設定は
   `AppConfig` として合成点で 1 回注入する」という規約を持つ
   （[`docs/specs/backend-architecture.md`](../specs/backend-architecture.md) §1）。S3 クライアントを app 内に
   置いてモジュールスコープで env を読むと、この規約を正面から破る。パッケージ側なら `@icasu/db/client` と
   同じ扱いで許される。
3. **`repositories/` ではない。** repo は「DB の読み書きだけを担い、業務判断を持たない」層と定義されている
   （同 §3）。S3 は DB ではなく、`find`/`add`/`save`/`remove` のコレクション語彙にも乗らない。

## 検討した代案

### `apps/backend/src/storage/` に置く（不採用）

パッケージを 1 つ増やさずに済むが、上記 2 の env 直読み問題が残る。回避するには `AppConfig` 経由で
S3 クライアントを注入することになり、**そのためだけに全ルートへクライアントを引き回す**配線が要る
（既存の repo はどれも `db` を静的 import している）。一貫性が壊れる。

### `AppConfig` に載せて Context 経由で配る（不採用）

設定注入の原則には最も忠実だが、`db` が静的 import なのに S3 だけ Context 経由という**新しい非対称**を作る。
どちらかに揃えるなら、既存の db に合わせる方が変更が小さい。

## 結果

- ルート `CLAUDE.md` のパッケージ表と `pnpm-workspace.yaml` の対象に加わる。依存方向は `apps/*` → `packages/*`
  の一方向を守る。
- 公開面は presign / `headObject` / `copyObject` / `deleteObjects` の 4 系統に絞る。
  **`@aws-sdk/client-s3` の型を公開面に漏らさない**（差し替え余地を残すため）。
- 失敗は throw せず `Result` で返す（[`.claude/rules/result-type.md`](../../.claude/rules/result-type.md)）。
- 環境変数は `S3_BUCKET` / `AWS_REGION`、ローカルのみ `S3_ENDPOINT` と認証情報。
  **`S3_ENDPOINT` があれば `forcePathStyle: true`**（ローカルにワイルドカード DNS が無いため）。
- backend のテストではこのパッケージをテストダブルに差し替える（実ストレージを叩かない）。

## 見直す条件

S3 以外のストレージ（別クラウド・オンプレ）を同時にサポートする要求が出たら、公開面をインタフェースとして
切り、実装を選択できる形へ広げる。現時点では実装が 1 つしか無いので抽象化しない。
