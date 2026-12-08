import type { ICluster } from '@aws-cdk/aws-dsql-alpha';
import { SecretValue, Stack, type StackProps } from 'aws-cdk-lib';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';

import { Api } from './api.ts';
import { Cdn } from './cdn.ts';
import { Cognito } from './cognito.ts';
import { Files } from './files.ts';
import { Sessions } from './sessions.ts';

export interface WebStackProps extends StackProps {
  /** 論理環境名（例: `dev`、`prod`）。 */
  readonly stage: string;
  /** {@link DbStack} の DSQL クラスタ。 */
  readonly dsqlCluster: ICluster;
}

/**
 * Web スタック — すべてを単一の CloudFront distribution の背後で配信する:
 *
 *  - 認証用の Cognito（user pool + hosted UI クライアント）。
 *  - 静的 SPA は S3（private、OAC）から配信。クライアントサイドルートが
 *    `index.html` に解決されるよう CloudFront Function でフォールバックする。
 *  - Hono バックエンドを動かす Lambda Web Function（エンドポイントは `IamAuth`）。
 *  - CloudFront は JSON API を `/api/*`（プレフィックス除去）、OAuth 遷移を `/auth/*`
 *    （除去なし）として同一エンドポイントへ OAC で署名して転送し、API と静的コンテンツが
 *    単一オリジンを共有する。エンドポイントはこの distribution からの呼び出しだけを受け付ける。
 */
export class WebStack extends Stack {
  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);

    // --- Lambda Web Function（Hono） --------------------------------------
    const api = new Api(this, 'Api', {
      stage: props.stage,
      dsqlCluster: props.dsqlCluster,
    });

    // --- CloudFront（静的 SPA + /api・/auth プロキシ） ---------------------
    const cdn = new Cdn(this, 'Cdn', {
      stage: props.stage,
      apiHost: api.apiHost,
    });

    // --- Cognito（コールバックに CloudFront の URL が必要） -----------------
    const cognito = new Cognito(this, 'Cognito', {
      stage: props.stage,
      appUrl: cdn.appUrl,
    });

    // --- セッションストア（DynamoDB）+ Cookie 署名シークレット --------------
    const sessions = new Sessions(this, 'Sessions', { stage: props.stage });
    const cookieSecret = new Secret(this, 'CookieSecret', {
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
    });

    // --- ファイル用 S3 バケット（CORS の許可オリジンに cdn.appUrl が要るため Cdn の後） -----
    const files = new Files(this, 'Files', { stage: props.stage, appUrl: cdn.appUrl });

    // --- API の配線: セッションストア・ファイルストレージ・OIDC 設定・CloudFront からの呼び出し許可 ---
    // エンドポイントの IamAuth はオリジンを閉じるためのもので、利用者の認証ではない — ブラウザは
    // セッション Cookie しか持たず、認証は Hono のセッションミドルウェアが行う。
    // CloudFront / Cognito に依存する設定（OIDC と、CORS で CloudFront に依存するファイル用バケット）は
    // シークレット経由で、それ以外は revision の環境変数で
    // 渡す（分け方の理由は Api.addConfigSecret）。Cookie シークレットは環境変数として注入しており、
    // 将来の強化策として、これも実行時に Secrets Manager から読む方式に変える余地がある。
    const issuer = `https://cognito-idp.${this.region}.amazonaws.com/${cognito.userPool.userPoolId}`;
    const clientId = cognito.userPoolClient.userPoolClientId;
    api.grantSessionStore(sessions.table);
    api.grantFileStorage(files.bucket);
    api.addConfigSecret({
      OIDC_ISSUER: SecretValue.unsafePlainText(issuer),
      OIDC_AUTHORIZE_URL: SecretValue.unsafePlainText(`${cognito.domainBaseUrl}/oauth2/authorize`),
      OIDC_TOKEN_URL: SecretValue.unsafePlainText(`${cognito.domainBaseUrl}/oauth2/token`),
      OIDC_JWKS_URL: SecretValue.unsafePlainText(`${issuer}/.well-known/jwks.json`),
      OIDC_CLIENT_ID: SecretValue.unsafePlainText(clientId),
      OIDC_CLIENT_SECRET: cognito.userPoolClient.userPoolClientSecret,
      AUTH_REDIRECT_URI: SecretValue.unsafePlainText(`${cdn.appUrl}/auth/callback`),
      AUTH_LOGOUT_URL: SecretValue.unsafePlainText(
        `${cognito.domainBaseUrl}/logout?client_id=${clientId}&logout_uri={redirect}`,
      ),
      APP_BASE_URL: SecretValue.unsafePlainText(cdn.appUrl),
      S3_BUCKET: SecretValue.unsafePlainText(files.bucket.bucketName),
    });
    api.addEnvironment({
      OIDC_SCOPES: 'openid email profile',
      COOKIE_NAME: '__Host-sid',
      COOKIE_SECURE: 'true',
      COOKIE_SECRET: cookieSecret.secretValue.unsafeUnwrap(),
      SESSION_TABLE_NAME: sessions.table.tableName,
    });
    api.grantInvokeToDistribution(cdn.distributionArn);
  }
}
