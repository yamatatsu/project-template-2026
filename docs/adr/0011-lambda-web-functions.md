# ADR 0011 — API を Lambda Web Functions で動かし、オリジンを CloudFront OAC で閉じる

- ステータス: **採用**（2026-12-08）
- 関連: [ADR 0009](0009-files-bucket-outside-cloudfront.md)（API と SPA は単一の CloudFront distribution に束ねる前提）

## 背景

API は「CloudFront → API Gateway HTTP API → Lambda（Event Function。`hono/aws-lambda` の `handle`）」で
動いていた。CloudFront を単一の入口にしているが、API Gateway の `execute-api` ドメインはインターネットに
公開されたままで、**CloudFront を迂回して直接叩ける**。CloudFront 側で施す制御（将来の WAF・
レート制限・地理制限、`/api` プレフィックスの除去を前提にした経路）が、迂回経路には一切効かない。

2026 年秋に Lambda の新しい形態として **Lambda Web Functions** が出た。ポートで listen する普通の
HTTP サーバをそのまま動かせて、エンドポイントの認証方式に `IamAuth` を選ぶと、CloudFront の
**OAC（origin access control）で署名されたリクエストだけ**を受け付けるようにできる。東京リージョンでも
使える。

## 決定

API を Lambda Web Functions で動かす。エンドポイントは `HomeRegion` + `IamAuth` にして CloudFront に
OAC（`lambda` / `always-amz-auth` / `sigv4`）を付け、リソースベースポリシーで**この distribution からの
呼び出しだけ**を許可する。API Gateway は撤去する。

## 理由

1. **オリジンを閉じられる（決め手）。** 署名の無い直接アクセスはエンドポイントで拒否されるので、
   CloudFront が唯一の入口であることをインフラ側で保証できる。アプリ側に共有シークレットの検証を
   足す必要もない。
2. **ブラウザ側の変更が要らない。** Web Function オリジンの OAC は POST/PUT/PATCH を `UNSIGNED-PAYLOAD`
   で署名するので、ブラウザが `x-amz-content-sha256` を付けなくてよい（代案 B との差）。BFF の認証は
   Cookie で、`Authorization` ヘッダを使わないため、cache policy に `Authorization` を足す制約にも
   当たらない。
3. **ローカルと本番が同じエントリになる。** `@hono/node-server` の `serve` がそのまま本番で動き、
   API Gateway のイベントと Request の相互変換（複数 `Set-Cookie` などで挙動が割れうる層）が無くなる。
4. 副次的な利点として、I/O 待ちが課金されない active CPU 課金と、1 環境あたりの多重実行による
   コールドスタートの減少もある。ただし判断はこれらに依存しない。

## 検討した代案

### A — API Gateway + Event Function のまま、CloudFront から秘密ヘッダを付けて検証する（不採用）

CloudFront の custom header に共有シークレットを載せ、Hono のミドルウェアで照合する定番の方法。
動くが、**閉じているかどうかをアプリのコードが握る**ことになる（ミドルウェアの差し忘れや順序の
誤りで黙って開く）。シークレットのローテーション運用も増える。HTTP API にはリソースポリシーが無く、
REST API に移っても CloudFront 経由に限定する手段は WAF か秘密ヘッダになり、構成の簡素さで劣る。

### B — Lambda Function URL + OAC（不採用）

オリジンは閉じられるが、Function URL の OAC は POST/PUT のボディを署名に含めるため、**ブラウザが
ボディの SHA-256 を `x-amz-content-sha256` で送る必要がある**。Hono RPC クライアントの全リクエストに
手を入れることになる。実行モデルも Event Function のまま（1 リクエスト 1 環境）。

### C — Web Functions の `ApplicationManaged`（公開エンドポイント）（不採用）

移行のコストは同じなのに、エンドポイントのドメインが公開されるので決め手 1 を得られない。

## 結果

- CDK に Web Functions の L2 は無く、L1（`CfnWebFunction` / `Revision` / `Endpoint` / `CfnResourcePolicy` /
  `CfnOriginAccessControl`）で組む。`NodejsFunction` も使えないので、esbuild のバンドルとコード用 S3
  バケット（版管理付き）を自前で持つ。runtime は AWS SDK を同梱しないので `@aws-sdk/*` もバンドルする。
- **CloudFront / Cognito に依存する設定を revision の環境変数に置けない。** CloudFormation の
  `WebFunctionEndpoint` には `AutoDeploymentMode` が無く（API の既定 `Disabled` では `RevisionWeights` が
  必須）、エンドポイントは revision を名指しする。CloudFront のオリジンはそのエンドポイントのドメインを
  要するので、revision の環境変数に CloudFront の URL や Cognito クライアント（コールバック URL が
  CloudFront に依存）を入れると「revision → CloudFront → エンドポイント → revision」と循環する。
  そこで、これらの値は Secrets Manager の設定シークレットに置き、API が起動時に読む。revision は
  シークレットを**名前**で指す（ARN を参照すると同じ循環になる）。副次的に `OIDC_CLIENT_SECRET` が
  revision の環境変数（読み取り権限があれば平文で読める）から外れる。
  - 代わりにカスタムドメインで CloudFront の URL をデプロイ前に固定すれば循環は消えるが、テンプレートは
    ドメインを持たない前提なので採らない。
  - 名前参照なので、CloudFormation 上でシークレット（と実行ロールのポリシー）は revision より**後に**
    作られ・更新される。初回デプロイではシークレットができるまで実行環境の起動が失敗しうるし、
    シークレットの値だけが変わっても revision は作り直されない。未検証（実デプロイで確かめる）。
- 1 つの実行環境が既定で最大 64 リクエストを同時に処理する。モジュールスコープにリクエスト単位の状態を
  置けず、DB プールの `max: 1` は直列化のボトルネックになるため広げる。
- ログ（`requestId` の採番・`applicationLogLevel`・X-Ray 相関の喪失）への影響は
  [logs.md](../specs/logs.md) の「4」「5」節。
- 1 環境 = 2 vCPU / 2GB で固定、runtime は `nodejs24.x` の Arm64 のみ。

## 見直す条件

- **CDK に Web Functions の L2 が出たら**、L1 の自前実装（バンドル・コードバケット）を置き換える。
- **CloudFormation の `WebFunctionEndpoint` に `AutoDeploymentMode` が入ったら**、または
  カスタムドメインを持ったら、設定シークレットをやめて revision の環境変数に戻せないか検討する。
- 1 プロセスで多重実行することによる障害の波及（メモリリーク・イベントループの詰まり）が実害に
  なったら、`maxConcurrencyPerEnvironment` を下げるか、Event Function + 代案 A に戻すことを検討する。
- 利用者の分布が広がり `MultiRegion` エンドポイントを使うときは、OAC を `sigv4a` にし、opt-in
  リージョンを含めないこと（OAC が署名できず 403 になる）。
