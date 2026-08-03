#!/bin/sh
# Garage のバケットに CORS を入れる（冪等）。docker-compose の garage-init（ワンショット）
# サービスから実行される。CORS は garage の CLI サブコマンドに無いため S3 API
# （PutBucketCors）で入れる。本番はこれを CDK（apps/iac の Files construct）が設定する。
# バケット・アクセスキー・レイアウトは garage 本体が `server --single-node --default-bucket`
# で作るため、ここでは触らない。
set -eu

ENDPOINT="${S3_ENDPOINT:?}"
BUCKET="${S3_BUCKET:?}"
CORS_ORIGIN="${CORS_ORIGIN:?}"

# エンドポイントのホスト名がドットを含まない単一ラベル（compose のサービス名）なので、
# virtual-host 形式（<bucket>.garage）では名前解決できない。path 形式を明示する。
aws configure set default.s3.addressing_style path

# garage 側のブートストラップ（デフォルトバケット作成）が終わるまで待つ。
until aws s3api head-bucket --bucket "$BUCKET" --endpoint-url "$ENDPOINT" >/dev/null 2>&1; do
  echo "waiting for garage bucket \"$BUCKET\" at $ENDPOINT ..."
  sleep 1
done

# PUT は毎回上書きなので、コンテナ再作成時に再実行しても問題ない（冪等）。
aws s3api put-bucket-cors \
  --endpoint-url "$ENDPOINT" \
  --bucket "$BUCKET" \
  --cors-configuration "{
    \"CORSRules\": [{
      \"AllowedOrigins\": [\"$CORS_ORIGIN\"],
      \"AllowedMethods\": [\"PUT\", \"GET\", \"HEAD\"],
      \"AllowedHeaders\": [\"*\"],
      \"ExposeHeaders\": [\"ETag\"]
    }]
  }"

echo "Configured CORS on \"$BUCKET\" (origin=$CORS_ORIGIN)."
