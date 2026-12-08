# CLAUDE.md — apps/iac

AWS CDK (TypeScript) で作業する際のルール。アーキテクチャ・デプロイ手順・DSQL の
アプリ側 follow-up は [`README.md`](README.md) を参照。ここでは**コードを書くときの規約**に絞る。

## 構成

```
src/
  app.ts            # CDK エントリ（cdk.json の `app` が指す）。Stack を組み立てるだけの薄い層
  config.ts         # デプロイ設定（後述）
  stacks/
    db/
      index.ts      # DbStack（Aurora DSQL クラスタ + マイグレーション Trigger）
      migration.ts  # Migration construct（デプロイ中に drizzle マイグレーションを DSQL へ適用）
    web/
      index.ts      # WebStack 本体。construct を組み合わせるだけ
      api.ts        # Api construct（Lambda Web Function。エンドポイントは IamAuth）
      cdn.ts        # Cdn construct（S3 + CloudFront、/api・/auth を OAC 付きで API へ）
      cognito.ts    # Cognito construct（User Pool + hosted UI client）
cloudfront/         # CloudFront Functions（strip-api-prefix / spa-fallback）の JS
```

CDK はネイティブ TS 実行（`node src/app.ts`、`cdk.json` 参照）。ts-node 不要。

## 設定（config.ts）

- **ランタイム入力は環境変数 `STAGE` のみ**。値は `dev` / `prod` / 未設定のいずれか。
  未設定なら `dev` にフォールバックし、それ以外は例外を投げる（`resolveStage`）。
- **CDK context は使わない**。`app.node.tryGetContext(...)` や `cdk deploy -c key=value` で
  設定値を渡さないこと。`STAGE` 以外の値（`region` / `account` / `stackPrefix` など）は
  すべて `config.ts` 内に**定数**として定義する。
- stage ごとの差分は `devConfig` / `prodConfig` の2つの定数オブジェクトで表現し、
  `STAGE` で切り替える。設定値を増やすときは両方に追記する。
- デプロイは `STAGE=prod cdk deploy --all` のように環境変数で指定する。

## Stack / construct を書くときの規約

- **`CfnOutput` は使わない**。CI/CD ランタイムにスタックの内部情報（エンドポイント・
  バケット名・User Pool ID など）を余計なヒントとして晒さないため。値が必要なら
  construct のプロパティ経由でコード内で受け渡す。
- **不要な public 属性を作らない**。外部（他 construct / app.ts）から参照しない値は
  インスタンス属性にせずローカル変数に留める。別メソッドで使うが外部公開不要なものは
  `private` にする。属性を消すときは参照箇所を grep で確認してから。
- **CloudFront まわりなど凝集した一塊は construct に切り出す**（例: `Cdn`）。
  `WebStack` 本体は construct を組み立て依存を繋ぐだけの薄い層に保つ。
- **API の利用者認証はエッジではなく Hono 内で行う**。本構成は RFC 10017 の BFF パターンを採用する。
  ブラウザはセッション Cookie のみを持ちトークンを受け取らないため、エッジに JWT 検証は置かない。
  Web Function エンドポイントの `IamAuth` は CloudFront 以外からのアクセスを閉じるためのもので、
  利用者の認証ではない（[ADR 0011](../../docs/adr/0011-lambda-web-functions.md)）。
- **CloudFront / Cognito / ファイル用バケットに依存する値は `api.addEnvironment` ではなく
  `api.addConfigSecret` に渡す**。revision の環境変数に入れると「revision → CloudFront →
  エンドポイント → revision」と依存が循環し、デプロイが失敗する（synth は警告だけで通る。ADR 0011）。
  シークレットに移せるキーの制約は [`backend-architecture.md`](../../docs/specs/backend-architecture.md)
  「1. 合成点と設定注入」。
- **設定シークレットにキーを足すときは、キーの追加とそれを必須にするコード変更を別のデプロイに分ける**。
  シークレットは revision より後に更新されるので、同時に出すと新 revision が古いシークレットで起動して落ちる。

## ドキュメントとの整合

コードを変更したら、`README.md` と各ファイルの doc コメントが実装と乖離していないか
必ず確認すること。特に設定の渡し方・スタック構成・デプロイ手順・公開属性を変えたときは
README / コメントも同時に更新する。

## 確認コマンド（リポジトリルートから）

| 目的           | コマンド                                     |
| -------------- | -------------------------------------------- |
| 型チェック     | `vp check`                                   |
| 差分プレビュー | `vp run cdk:diff`                            |
| デプロイ       | `vp run cdk:deploy`（`STAGE` で stage 指定） |
