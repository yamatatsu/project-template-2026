# ログ設計

このドキュメントは、本モノレポのログと監査ログが**なぜこの形なのか**を人が読んで理解するための
設計書。実装は `packages/logger`（`@icasu/logger`）と各パッケージの `audit.ts` にあり、
**このドキュメントとコードが食い違ったらコードが正**。日々の作業ルール（何をすべきか）は
[`packages/logger/CLAUDE.md`](../../packages/logger/CLAUDE.md) と
[`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)「監査ログ」に置く。

## 概要

ログ基盤は [pino](https://getpino.io/) の薄いラッパ。構造化 JSON を stdout に出し、本番（Lambda Web Functions）では CloudWatch Logs が拾う。

- **本番もローカルも同じ Node サーバ（`apps/backend/src/index.ts`）が動き、1 プロセスが並行に
  リクエストを処理する**（[ADR 0011](../adr/0011-lambda-web-functions.md)）。これがリクエストスコープ
  設計の主要因になる（後述）。
- **監査ログは通常のアプリログと同じ log group** に、`logType: 'audit'` を目印にして出す。

### 中心不変条件 —— 監査証跡はログレベルで消えない

> 監査ログは、運用がアプリのログレベルを上げても消えてはならない。

証跡が消える経路を塞ぐのがログ設計の第一目的で、「5. 出力の形と運用上の約束」の
監査ログ専用インスタンスとプラットフォーム側のログレベルを上げない方針は、どちらもこの一線を守るためにある。

---

## 1. ログの 3 分類

目的が違えば量も保持期間も変更の圧力も違うので、混ぜない。

| 種類         | 目的                     | 出す場所                                | 実体                          |
| ------------ | ------------------------ | --------------------------------------- | ----------------------------- |
| アクセスログ | 障害調査・レイテンシ     | 最外周ミドルウェアが全リクエストに 1 行 | `logger.info({…}, 'request')` |
| **監査ログ** | 「誰が何をしたか」の証跡 | 状態が変わる地点で明示的に emit         | `auditLog(event)`             |
| 診断ログ     | デバッグ                 | 任意                                    | `logger.debug/info/warn/…`    |

両者は `requestId` で突き合わせる。1 リクエストは必ず 1 本のアクセスログを持ち、監査ログは 0 本以上。

---

## 2. 監査ログをミドルウェアで自動生成しない

**理由: HTTP の method / path / status からは「何がどう変わったか」を復元できない。**

`DELETE /tasks/:id → 200` から取れるのは「誰がどの id を消したか」までで、更新の before/after
（版や status の遷移）は取れない。ミドルウェアで自動生成すれば書き忘れは構造的に起きないが、
記録できる内容が HTTP の語彙に縛られる。

監査ログは HTTP の副産物ではなく**ドメインイベント**なので、それが起きたと確定した場所から
ドメインの語彙（`task.deleted`）で emit する。網羅性はレビューと型（action の値集合）で担保する。

アクセスログは逆で、全リクエストを漏れなく 1 行にするのが目的なのでミドルウェアが自動で出す。

### emit は型付き関数に閉じる

フリーテキストで書かせない。action 名の値集合を単一定義源に置き、そこから型で縛る。

| 関数                               | 置き場所                             | 使う人                                      |
| ---------------------------------- | ------------------------------------ | ------------------------------------------- |
| `auditLog(event)`                  | `packages/logger`                    | 下記ラッパの実装（直接は呼ばない）          |
| `auditAuth(action, params?)`       | `packages/backend-auth/src/audit.ts` | 認証イベント（`auth.*`）                    |
| `audit(c, action, params?)`        | `apps/backend/src/audit.ts`          | ハンドラ。actor を `c.get('user')` から採る |
| `auditWithActor(action, actor, …)` | `apps/backend/src/audit.ts`          | `c.set('user')` 前の authZ ミドルウェア     |

`audit(c, …)` が actor を Context から採るのは、**呼び出し側に「誰が」を渡す余地を与えない**ため。
渡せると詐称も取り違えも起こりうる。

### action の語彙は依存の向きに従って分割する

`packages/logger` は監査レコードの**形**だけを決め、語彙を持たない。値集合は使う側が所有する。

- `packages/backend-auth/src/audit.ts` … `auth.*`（identity までしか知らないパッケージなので）
- `apps/backend/src/audit.ts` … `authz.*` と `task.*`（role 由来・ドメイン由来）

`apps/backend` の `auditActionValues` は RBAC の `actionValues`（`authorization.ts`）とは**別物**。
あちらは「許可の粒度」、こちらは「起きた事実の粒度」で、`task:write` ひとつが `task.created` /
`task.updated` / `task.deleted` の 3 事実に割れる。

---

## 3. 何を記録し、何を記録しないか

### 仕掛け所

| レイヤ        | 場所                                                     | イベント                                                                                  |
| ------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 認証（authN） | `packages/backend-auth`                                  | `auth.login.succeeded` / `auth.login.failed` / `auth.logout` / `auth.session.invalidated` |
| 認可（authZ） | `apps/backend/src/middleware/auth.ts`                    | `authz.denied`（403）/ `user.provisioned`（JIT）                                          |
| データ変更    | `apps/backend/src/routes/tasks.{post,put,delete}.ts`     | `task.created` / `task.updated` / `task.deleted`                                          |
| データ変更    | `apps/backend/src/routes/tasks.$taskId.comments.post.ts` | `comment.created`（`detail` は `taskId` だけ）                                            |
| 権限変更      | `apps/backend/src/routes/users.$userId.put.ts`           | `user.role_changed`（role が実際に変わったときだけ）                                      |
| ファイル変更  | `apps/backend/src/routes/files.*.ts`                     | `file.created` / `file.uploaded` / `file.renamed` / `file.moved` / `file.deleted`         |

認証イベントが監査ログの中核で、不正アクセス検知の材料はほぼここに出る。次点が `authz.denied`
（権限の無い操作の試行）。

### 記録しないもの（と、その理由）

| 対象                                | 理由                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 読み取り（`GET`）                   | 量が跳ね上がる一方、tasks は機微データではない。機微データを扱う要件が出たら `task.read` を足す                                       |
| 404 / 409                           | アクセスログの status から追える。409 は「他人の更新に負けた」だけで不正の兆候ではない                                                |
| Cookie が無い 401                   | ログイン前の正常な状態で、全訪問者が踏む。Cookie があるのにセッションが無い／リフレッシュ失敗だけを `auth.session.invalidated` に残す |
| 本文（`title`・コメントの本文など） | ユーザーが書いた内容。`task.updated` は版と status の**遷移だけ**を `detail` に残す                                                   |
| email                               | identity の真実源は IdP で `users` にも持たせていない。監査の主体も `userSub` に統一する                                              |
| リクエスト全体                      | ヘッダ・本文をまとめて吐かない（Cookie・認可コード・ボディが丸ごと落ちる）。アクセスログは method / path / status に限る              |

「試行して失敗した」ものを全部残すのではなく、**不正の兆候になるものだけ残す**という切り分け。

**ファイル操作にはこの 2 方針に対する例外が 2 つある**（根拠は
[ADR 0008](../adr/0008-file-audit-log-exceptions.md)。サーバがバイトを見ず、実アクセスが
ブラウザ ⇄ S3 で完結するため、GET を除外したままだと持ち出しの証跡が 1 件も残らない）。

- **presigned URL の発行（`file.url_issued`）を記録する。ただし `disposition=attachment` のときだけ**
  （inline プレビューは記録しない。再描画のたびに発行されるため）。
- **`detail` にファイル名と `parentId` を載せる**（行を消した後では名前を引けなくなるため）。
  フルパスと presigned URL 自体は載せない。

### 監査レコードの形

`logType: 'audit'` を目印に、アプリログと同じ log group へ構造化 JSON で出す
（CloudWatch Logs Insights の `filter logType = "audit"` で選り分ける）。

| 項目      | 意味                                                                 |
| --------- | -------------------------------------------------------------------- |
| `action`  | 起きた事実（`task.deleted` など）                                    |
| `outcome` | `success` / `failure`。action 名から自明でも横断集計のため独立       |
| `actor`   | 誰が（`userSub` / `role`）                                           |
| `target`  | 何に対して（`type` / `id`）                                          |
| `reason`  | 失敗の理由タグ（自由文でなく固定語彙。集計できるように）             |
| `detail`  | 補足。スカラーのみ（構造体を丸ごと吐かせない＝PII 混入と肥大の予防） |

加えてリクエストスコープの `requestId`（と認証後の `userSub` / `role`）が自動で載る。

---

## 4. リクエストスコープを AsyncLocalStorage で切る

**理由: API は 1 プロセスで並行にリクエストを処理するため。**

本番の Web Functions は 1 実行環境で既定 64 並列、ローカルの Node サーバも同じ。認証後に判明する
`userSub` を Logger インスタンスに足すと、並行する他リクエストのログに混ざる。

`requestId` はアクセスログのミドルウェアが UUID で採番する。Web Functions には Lambda の呼び出し
context（`awsRequestId`）が無いため。

`runInRequestScope` がキーの入れ物を AsyncLocalStorage に載せ、pino の `mixin` が毎行それを読んで
足す。Logger は 1 つ（＋監査用 1 つ）で、リクエストごとに子 Logger を作らない。この不変条件は
`packages/logger/src/logger.test.ts` の並行テストが守っている。

Hono の Context ではなく ALS を使うのは、ドメインやリポジトリなど Context を持たない層からも
同じ `logger` でスコープ付きのログを出せるようにするため。

### 未処理エラーも requestId 付きで残る

Hono はハンドラの throw を最内周の dispatch で捕まえて `onError` を呼ぶため、`onError` は
`runInRequestScope` の**内側**で実行される（実測で確認）。合成点（`apps/backend/src/app.ts`）の
`onError` が `logger.error({ error: err }, 'unhandled error')` で構造化ログに残し、レスポンスは内訳を
漏らさない 500 JSON に固定する。Hono 既定の `onError`（`console.error`）に任せると、スタックが
requestId 無しで構造化ログの外に出てしまう。なおこの場合もアクセスログは status=500 で 1 行出る
（`onError` がレスポンス化するので、requestLogger の `next()` は reject しない）。

---

## 5. 出力の形と運用上の約束

### 1 行 JSON の形

`{"level":"INFO","timestamp":"<ISO 8601>","service":"backend","message":"…", …}`。pino の既定から
次を変えている。

- **`level` は大文字の文字列**（pino 既定は数値 `30`）。Web Functions のプラットフォームは `level` の
  文字列を見て `applicationLogLevel` でログを落とすため、数値のままだとレベルとして解釈されない。
- `message` / `timestamp`（ISO）/ `error` のキー名。CloudWatch Logs Insights でそのまま引ける名前にそろえる。
- `pid` / `hostname` は載せない（実行環境ごとに変わるだけで相関に使えない）。

### 監査ログ専用インスタンスにレベルを焼き込む

アプリログと同じインスタンスで監査ログを出すと、運用がノイズ削減のため `LOG_LEVEL=warn` にした瞬間に
**証跡が黙って消える**。そこで監査ログだけ別インスタンス（レベル `info` 固定）にし、env では下げられない
ようにしている。消せるのはプラットフォーム側のログレベル設定だけ（次節）。

### Web Function の `applicationLogLevel` を INFO より上げない

`apps/iac` の Web Function の revision には `applicationLogLevel`（既定 `INFO`）があり、プラットフォームが
各ログ行の `level` を見て落とす。監査ログは `INFO` なので、これを `WARN` 以上にすると**監査ログ専用
インスタンスの防御と無関係に証跡が消える**。設定せず既定のままにし、ログレベルの調整は `LOG_LEVEL`
だけで行う。

### 同期で stdout に書く

`pino.destination()`（sonic-boom）や worker thread transport を使わず `process.stdout` に書く。実行環境の
停止は `SIGTERM` から 1 秒で、非同期バッファに残ったログ（特に監査ログ）が失われるため。整形
（pino-pretty）も transport なので本番では使わない。

### X-Ray のトレース ID は付かない

Web Functions の実行環境には `_X_AMZN_TRACE_ID` も X-Ray デーモンも無い。相関は `requestId` で取る。

### テストでログを黙らせる

- **他パッケージ**は `LOG_SILENT: 'true'`。監査ログ専用インスタンスはレベルを焼き込んであるので
  `LOG_LEVEL` では黙らず、両インスタンスを `silent` にできるこの変数だけが効く。本番では設定しない。
- **`packages/logger` 自身**は出力を検証するので黙らせず、`process.stdout.write` を spy して JSON 行を読む。

---

## 6. なぜ pino か

**性能は理由ではない。** リクエストあたりのログは 1〜2 行で、pino の速度は効かない。

Lambda Powertools Logger は AWS 可観測性スイートの入口として規約を共有できるのが利点だが、Web Functions
には Lambda の呼び出し context も X-Ray も無く、その利点が効かない。純粋なロガーとしては pino の方が素直
（Event Function 前提の挙動を持たない）。代案と判断の経緯は [ADR 0012](../adr/0012-pino-logger.md)。

## 7. 出力先と保持期間

`apps/iac` の `Api` construct が Web Function の LogGroup を明示的に作る。runtime は指定した log group に
加えて `<name>.local`（処理したリージョン分の写し）にも書くので、そちらも同じ保持期間で作る。

- **監査ログはアプリログと同じ log group** に流れる。分離するなら subscription filter か Firehose が
  必要で、テンプレの複雑度に見合わない。`logType: 'audit'` で選り分けられれば当面は足りる。
- **保持期間は証跡の要件で決める**（デバッグの都合ではない）。prod は 1 年 + `RETAIN`、
  dev は 1 週間 + `DESTROY`。

---

## 関連ファイル

| ファイル                                                                                               | 役割                                       |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| [`packages/logger/src/logger.ts`](../../packages/logger/src/logger.ts)                                 | ルート / 監査の Logger、リクエストスコープ |
| [`packages/logger/src/audit.ts`](../../packages/logger/src/audit.ts)                                   | 監査レコードの形と `auditLog`              |
| [`packages/backend-auth/src/audit.ts`](../../packages/backend-auth/src/audit.ts)                       | 認証イベントの値集合                       |
| [`apps/backend/src/audit.ts`](../../apps/backend/src/audit.ts)                                         | 認可・ドメインイベントの値集合と `audit`   |
| [`apps/backend/src/middleware/request-logger.ts`](../../apps/backend/src/middleware/request-logger.ts) | スコープ確立とアクセスログ                 |
| [`apps/iac/src/stacks/web/api.ts`](../../apps/iac/src/stacks/web/api.ts)                               | LogGroup・保持期間・`LOG_*` の注入         |
