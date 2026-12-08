# ADR 0012 — ロガーを Powertools Logger から pino に替える

- ステータス: **採用**（2026-12-08）
- 関連: [ADR 0011](0011-lambda-web-functions.md)（API を Lambda Web Functions で動かす）

## 背景

`@icasu/logger` は AWS Lambda Powertools Logger の薄いラッパだった。ロガー単体としては pino の方が
素直だと分かったうえで Powertools を選んだのは、Metrics / Tracer / Idempotency を後から足すときに
cold start 判定・`service` 名・`POWERTOOLS_*` の規約を共有できるからだった。

ADR 0011 で API を Lambda Web Functions に移した。Web Functions の実行環境には Lambda の呼び出し
context（`awsRequestId`・cold start）も `_X_AMZN_TRACE_ID` / X-Ray デーモンも無い。Powertools の
`addContext` と Tracer はこの環境では働かず、X-Ray SDK 自体も 2026-02-25 からメンテナンスモードに入っている。

## 決定

`@icasu/logger` を pino で実装し直し、Powertools を依存から外す。公開 API は `logger` /
`runInRequestScope` / `appendRequestKeys` / `auditLog` に絞る（リクエストスコープのキーは pino の
`mixin` で毎行に足すので、子 Logger を引く `getLogger()` は要らない）。

## 理由

1. **Powertools を選んだ前提が消えた。** スイートの入口としての価値は呼び出し context と X-Ray に
   依存しており、Web Functions ではどちらも無い。
2. **Event Function 前提の挙動を回避するコードが要らなくなる。** env によるレベル上書きの優先順位、
   子 Logger ごとの cold start 判定、インスタンスごとの `Console`（テストで spy できない）は pino には無い。
3. 呼び出しのシグネチャ（`logger.info(obj, msg)`）が Node のエコシステムで最も一般的で、テンプレートを
   使う人が迷わない。

## 検討した代案

### A — Powertools Logger のまま使い続ける（不採用）

動く。ただし癖を避けるための規約（`addContext` 禁止・テスト用の `POWERTOOLS_DEV`・ALC 相当の変数で
黙らせる）を抱え続ける理由が、Metrics / Tracer を足す将来像だけになり、その将来像が Web Functions では
成り立たない。

### B — `console.log(JSON.stringify(...))` の自作（不採用）

依存は減るが、レベル判定・Error の直列化・`redact` を自前で持つことになる。pino の依存 1 つで済むものを
書き直す価値がない。

## 結果

- 出力の形（`level` を大文字の文字列にする・ISO timestamp・`message` キー）は pino の既定と違うので
  自前で設定する。Web Functions は `level` の文字列でログを落とすため、数値のままにできない
  （[logs.md](../specs/logs.md)「5」節）。
- 非同期の destination / worker thread transport は使わず `process.stdout` に同期で書く。実行環境の停止は
  `SIGTERM` から 1 秒で、バッファが失われる。
- 環境変数は `LOG_SERVICE_NAME` / `LOG_LEVEL` / `LOG_SILENT`（テスト用）になる。

## 見直す条件

- Web Functions で Lambda の呼び出し context や OpenTelemetry ベースのトレースが使えるようになり、
  ログとトレースの相関を取りたくなったら、そのトレース基盤のロガー統合を検討する。
