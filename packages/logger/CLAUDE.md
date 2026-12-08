# CLAUDE.md — packages/logger

構造化ログと監査ログの実体（`@icasu/logger`）。pino の薄いラッパで、`apps/*` と `packages/*` が共有する。

**設計の根拠（なぜこの形か・出力の形・なぜ pino か）は
[`docs/specs/logs.md`](../../docs/specs/logs.md)**。ここには作業ルール（何をすべきか）だけを書く。
**どこに監査ログを仕掛けるか**は [`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)「監査ログ」。

## 公開 API（index.ts）

| API                           | 使う場面                                                              |
| ----------------------------- | --------------------------------------------------------------------- |
| `logger`                      | 全ログをこれで出す。スコープ内ならスコープのキーが自動で載る          |
| `runInRequestScope(keys, fn)` | リクエストスコープを確立する。合成点の最外周から 1 回だけ             |
| `appendRequestKeys(keys)`     | 以降このリクエストの全ログに載るキーを足す（認証後の `userSub` など） |
| `auditLog(event)`             | 監査レコードを 1 件出す。**各パッケージのラッパ経由で呼ぶ**           |

## ルール

- **リクエスト単位のキーは `appendRequestKeys` で足す**。`logger.child()` や `logger.setBindings()` で
  足さない（`logger` は全リクエストで共有なので、並行する他リクエストに漏れる）。
- 呼び出しは pino の形 `logger.info({ ...fields }, 'message')`。Error は `{ error: err }` で渡す。
- **`auditLog` を直接呼ばない**。action 名の値集合を持つラッパ（`apps/backend/src/audit.ts` の
  `audit` / `auditWithActor`、`packages/backend-auth/src/audit.ts` の `auditAuth`）を通す。
- **`detail` にはスカラーだけ載せる**。構造体を丸ごと渡さない。
- **email をログに載せない**。identity は `userSub` に統一する。
- **`pino.destination()` / transport（pino-pretty 含む）を使わない**。非同期バッファは停止時に失われる。
- **`apps/iac` の Web Function で `applicationLogLevel` を設定しない**（既定 INFO。上げると監査ログが消える）。

## 環境変数

| 変数               | 用途                                                                      |
| ------------------ | ------------------------------------------------------------------------- |
| `LOG_SERVICE_NAME` | 全ログに載る `service`                                                    |
| `LOG_LEVEL`        | **アプリログ**のレベル（既定 `info`）。監査ログはこれでは黙らない         |
| `LOG_SILENT`       | `true` で監査ログ含め全ログを黙らせる。**テスト専用**（本番で設定しない） |

> `@icasu/backend-auth` は「パッケージ内で `process.env` を読まない」規約だが、このパッケージを import
> する以上ここの env 規約には従う。設定注入の対象は認証設定（`AuthConfig`）であって、横断的関心事である
> ログの出力先ではない。

## テスト

- **他パッケージ**は `vite.config.ts` の `test.env` に `LOG_SILENT: 'true'` を指定して黙らせる。
- **このパッケージ自身**は黙らせず、`src/test-support.ts` の `captureStdout()` で出力を検証する。

## コマンド（このパッケージ内から）

| 目的       | コマンド                    |
| ---------- | --------------------------- |
| 型チェック | `vp check`                  |
| テスト     | `vp test` / `vp test watch` |
