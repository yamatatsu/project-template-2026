# ADR 0006 — ローカル開発の S3 互換ストレージに Garage を使う

- ステータス: **採用**（2026-08-01）
- 前提: [ADR 0002](0002-presigned-direct-s3-transfer.md)・[ADR 0003](0003-presign-signature-in-url.md)

## 背景

presigned URL は **SigV4 の署名検証が実際に動く**必要があるため、素のモックサーバでは代替できない。
ローカル開発でも S3 API 互換の実体が要る。

このリポは既に「ローカルと本番で同じ経路を使い、環境差を作らない」方針を持つ
（[`packages/db/CLAUDE.md`](../../packages/db/CLAUDE.md)）。

## 決定

**[Garage](https://garagehq.deuxfleurs.fr/) を `docker-compose.yml` に追加する。**

## 理由

今回使う API がすべて実装済みであることを公式の互換表で確認した。

| 必要な機能                                    | Garage                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| presigned URL                                 | ✅                                                                             |
| バケット CORS 設定（`PutBucketCors`）         | ✅                                                                             |
| `HeadObject` / `CopyObject` / `DeleteObjects` | ✅                                                                             |
| Multipart upload（将来用）                    | ✅                                                                             |
| ライフサイクル                                | ✅ `Expiration` と `AbortIncompleteMultipartUpload` のみ（今回はこれで足りる） |

未実装なのはバージョニング・ACL/ポリシー・オブジェクトロック・SSE・タグ付け・レプリケーションで、
いずれもこの計画では使わない。

## 検討した代案

- **dev 用の実 S3 バケット（不採用）** —— 本番と同一挙動なのは最良だが、**ローカル起動に AWS 認証情報が必須**
  になりオフライン開発ができない。既存の compose（Postgres / DynamoDB Local / OIDC mock）が全部ローカル
  完結しているので、ここだけ外部依存にするのは一貫性を欠く。
- **LocalStack（不採用）** —— S3 以外もまとめて賄えるが、コンテナが重く起動時間が延びる。現時点で必要なのは
  S3 だけ。
- **MinIO（不採用）** —— 最も普及しているが、コミュニティ版の機能縮小とライセンス（AGPL v3）の議論を
  抱える。Garage が必要な API を満たす以上、その論点を持ち込む理由がない。
- **RustFS（不採用）** —— Apache-2.0 で筋は良いが 2025 年に登場したばかりで成熟度が劣る。Garage が動く限り
  切り替える理由がない。

## 結果

- **単一ノード向けの調整と、起動後のブートストラップが要る。** 公式 cookbook の「real-world」設定は
  マルチノード前提なのでそのまま写すと動かない。既存の `dynamodb-init` と同じワンショット init コンテナで
  吸収する。**具体的な手順は [`docs/plans/0001-file-manager-s3.md`](../plans/0001-file-manager-s3.md) §8.1**
  （実装後は `README.md`）。
- **MinIO Console 相当の管理 UI が無い。** 中身の確認は `aws s3 --endpoint-url` で行う。
- **`response-content-disposition` クエリ上書きの対応が未確認。** 非対応でも、キー末尾に元のファイル名を
  含める設計（[ADR 0007](0007-file-tree-parent-id.md)）により既定のダウンロード名は成立する。
  影響はローカルでリネーム後にダウンロードしたときの名前だけで、本番 S3 は対応済み。

## 見直す条件

Garage が必要な S3 API に追随できなくなったとき、または本番のストレージが S3 以外に変わったときに
再検討する。
