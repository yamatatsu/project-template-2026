import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ICluster } from '@aws-cdk/aws-dsql-alpha';
import {
  AssetHashType,
  DockerImage,
  Fn,
  Lazy,
  RemovalPolicy,
  type SecretValue,
  Stack,
} from 'aws-cdk-lib';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import {
  ManagedPolicy,
  PolicyDocument,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import {
  CfnResourcePolicy,
  CfnWebFunction,
  CfnWebFunctionEndpoint,
  CfnWebFunctionRevision,
} from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, type IBucket } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, type ISource, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { buildSync } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));
const BACKEND_SRC_DIR = join(here, '../../../../backend/src');
const BACKEND_ENTRY = join(BACKEND_SRC_DIR, 'index.ts');

export interface ApiProps {
  /** 論理環境名（例: `dev`、`prod`）。 */
  readonly stage: string;
  /** {@link DbStack} の DSQL クラスタ。 */
  readonly dsqlCluster: ICluster;
}

/**
 * Hono の API を動かす Lambda Web Function（エンドポイントは `IamAuth`）。
 *
 * 配線はコンストラクタでは済ませない: OIDC の設定は（Cognito 経由で）CloudFront の URL に依存し、
 * その CloudFront はこのエンドポイントのホストに依存するため。Cognito・セッションストア・CloudFront が
 * 揃ってから {@link addEnvironment} / {@link addConfigSecret} / {@link grantSessionStore} /
 * {@link grantFileStorage} / {@link grantInvokeToDistribution} を呼ぶこと。
 */
export class Api extends Construct {
  /** Web Function エンドポイントのホスト（`<id>.<shard>.lambda-web.<region>.on.aws`）。 */
  readonly apiHost: string;

  private readonly functionName: string;
  private readonly role: Role;
  private readonly webFunction: CfnWebFunction;
  private readonly endpoint: CfnWebFunctionEndpoint;
  private readonly environment: Record<string, string>;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);

    const stack = Stack.of(this);
    const isProd = props.stage === 'prod';
    // Web Function の名前はアカウント内の全リージョンで一意でなければならない。stage を含む
    // スタック名から派生させて dev / prod の衝突を避ける。
    const functionName = `${stack.stackName}-Api`;
    this.functionName = functionName;

    // 監査ログ（logType=audit）がここに流れるため、保持期間はデバッグの都合ではなく証跡の
    // 要件で決める。LogGroup の既定 removalPolicy は RETAIN だが、他のリソース（Sessions）と
    // そろえて stage で明示する。runtime は指定した log group に加えて `<name>.local`（処理した
    // リージョン分の写し）にも書くので、そちらも同じ保持期間で先に作っておく（runtime 任せだと無期限）。
    const logGroupName = `/aws/lambda/web/${functionName}`;
    const logGroups = [logGroupName, `${logGroupName}.local`].map(
      (name, i) =>
        new LogGroup(this, i === 0 ? 'ApiFnLogs' : 'ApiFnLocalLogs', {
          logGroupName: name,
          retention: isProd ? RetentionDays.ONE_YEAR : RetentionDays.ONE_WEEK,
          removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
        }),
    );

    this.role = new Role(this, 'ApiFnRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

    const code = this.deployCode(functionName, isProd);

    this.environment = {
      DSQL_ENDPOINT: props.dsqlCluster.clusterEndpoint,
      DSQL_REGION: stack.region,
      // NODE_OPTIONS を指定すると runtime 既定のヒープ上限（1024MB）が消えるため、明示し直す。
      NODE_OPTIONS: '--enable-source-maps --max-old-space-size=1024',
      POWERTOOLS_SERVICE_NAME: 'backend',
      POWERTOOLS_LOG_LEVEL: 'INFO',
    };

    // Web Function・Revision・Endpoint は互いを名前（文字列）で参照するので CloudFormation が依存を
    // 推論できない。明示しないと Revision が Function より先に作られて失敗する。
    this.webFunction = new CfnWebFunction(this, 'ApiFn', { functionName });

    const revision = new CfnWebFunctionRevision(this, 'ApiFnRevision', {
      functionName,
      buildConfig: {
        codeConfig: { s3Object: code },
        runtimeConfig: { runtime: 'nodejs24.x' },
      },
      serviceConfig: {
        executionRoleArn: this.role.roleArn,
        timeoutSeconds: 30,
        environmentVariables: Lazy.any({ produce: () => this.environment }),
        telemetryConfig: {
          // applicationLogLevel は既定（INFO）のまま触らない。プラットフォームがログの `level` を見て
          // 落とすので、INFO より上げると監査ログ（INFO）が黙って消える（docs/specs/logs.md）。
          loggingConfig: { logGroup: logGroupName },
        },
      },
    });
    revision.node.addDependency(this.webFunction);
    // runtime が先に log group を作ると保持期間なしになり、CDK 側の作成も名前の衝突で失敗する。
    revision.node.addDependency(...logGroups);

    this.endpoint = new CfnWebFunctionEndpoint(this, 'ApiEndpoint', {
      functionName,
      endpointName: 'cloudfront',
      endpointType: 'HomeRegion',
      // OAC で署名された CloudFront からのリクエストだけを通す（ADR 0011）。
      authType: 'IamAuth',
      revisionWeights: [{ revisionId: revision.attrRevisionId, weight: 100 }],
    });
    this.endpoint.node.addDependency(this.webFunction);
    this.apiHost = this.endpoint.attrDomainName;

    // API は admin ロールで接続するため admin の connect 権限を付与する
    // （packages/db/src/client.ts は DSQL_USER 未設定時に admin + admin トークンを使う。
    // grant と接続ロールは必ず揃えること）。
    // TODO: AWS は admin を日常運用に使わずカスタム DB ロール + dsql:DbConnect を推奨。
    // 将来 app 用ロールを作成し DSQL_USER を渡したうえで grantConnect に切り替える。
    props.dsqlCluster.grantConnectAdmin(this.role);
  }

  /** ランタイム環境変数を注入する（Cognito / DynamoDB が揃った後に呼ぶ）。 */
  addEnvironment(vars: Record<string, string>): void {
    Object.assign(this.environment, vars);
  }

  /**
   * CloudFront / Cognito に依存する設定を、起動時に読むシークレットとして渡す。revision の環境変数に
   * 入れると「revision → CloudFront → エンドポイント → revision」と依存が循環する（ADR 0011）。
   *
   * revision はシークレットを名前で指す（ARN を参照すると同じ循環になる）。削除したシークレットの名前は
   * 復旧期間（7〜30 日）のあいだ再利用できないため、スタックの作成ごとに変わる StackId の UUID を名前に
   * 含め、スタックを作り直してもすぐ再デプロイできるようにする。
   */
  addConfigSecret(vars: Record<string, SecretValue>): void {
    const stackUuid = Fn.select(2, Fn.split('/', Stack.of(this).stackId));
    const secretName = `${this.functionName}/config/${stackUuid}`;
    const secret = new Secret(this, 'ConfigSecret', { secretName, secretObjectValue: vars });
    secret.grantRead(this.role);
    this.environment.API_CONFIG_SECRET_ID = secretName;
  }

  /** API にセッションストアへの読み書き権限を付与する。 */
  grantSessionStore(table: ITable): void {
    table.grantReadWriteData(this.role);
  }

  /** API にファイル用バケットへの読み書き権限を付与する。 */
  grantFileStorage(bucket: IBucket): void {
    bucket.grantReadWrite(this.role);
  }

  /**
   * 指定した CloudFront distribution にだけエンドポイントの呼び出しを許可する。
   * `IamAuth` のエンドポイントは、この許可が無い限り OAC の署名付きリクエストも 403 で拒む。
   */
  grantInvokeToDistribution(distributionArn: string): void {
    new CfnResourcePolicy(this, 'CloudFrontInvokePolicy', {
      resourceArn: this.webFunction.attrFunctionArn,
      policyDocument: new PolicyDocument({
        statements: [
          new PolicyStatement({
            principals: [new ServicePrincipal('cloudfront.amazonaws.com')],
            actions: ['lambda:InvokeWebFunctionEndpoint'],
            resources: [this.endpoint.attrEndpointArn],
            conditions: { StringEquals: { 'aws:SourceArn': distributionArn } },
          }),
        ],
      }),
    });
  }

  /**
   * バンドル済みのコードを専用バケットへ置き、revision が参照する S3 オブジェクトを返す。
   *
   * CDK の bootstrap バケットを使わないのは、Lambda サービスプリンシパルに読み取りを許す
   * バケットポリシーが必要で、bootstrap のバケットにはそれを足せないため。
   */
  private deployCode(
    functionName: string,
    isProd: boolean,
  ): CfnWebFunctionRevision.S3ObjectProperty {
    const { account, region, partition } = Stack.of(this);

    // revision は S3 オブジェクトの版を指すため、バージョニングが必須。
    const codeBucket = new Bucket(this, 'CodeBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !isProd,
    });
    codeBucket.addToResourcePolicy(
      new PolicyStatement({
        principals: [new ServicePrincipal('lambda.amazonaws.com')],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [codeBucket.arnForObjects('*')],
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          // 読み取り元の ARN は関数ではなく revision 配下になるため、`/*` で受ける。
          ArnLike: {
            'aws:SourceArn': `arn:${partition}:lambda:${region}:${account}:web-function/${functionName}/*`,
          },
        },
      }),
    );

    const deployment = new BucketDeployment(this, 'DeployCode', {
      sources: [backendBundle()],
      destinationBucket: codeBucket,
      // revision は zip をそのまま受け取る。
      extract: false,
      // 切り戻し先の旧 revision が参照するバンドルを消さない。
      prune: false,
    });
    // revision の作成時に Lambda サービスがコードを読むので、上のバケットポリシーを先に付ける。
    deployment.node.addDependency(codeBucket);

    return {
      bucket: codeBucket.bucketName,
      key: Fn.select(0, deployment.objectKeys),
      versionId: Fn.select(0, deployment.objectVersionIds),
    };
  }
}

/**
 * `apps/backend/src/index.ts`（Node サーバのエントリ）を zip 1 個に固める。
 *
 * - runtime はパッケージ直下の `index.js` を読むので、出力名を合わせる。
 * - Web Functions の runtime は AWS SDK を同梱しないため、`@aws-sdk/*` も external にせず含める。
 * - CJS で出すのは、`package.json` の `"type": "module"` を同梱せずに `index.js` を読ませるため。
 */
function backendBundle(): ISource {
  return Source.asset(BACKEND_SRC_DIR, {
    assetHashType: AssetHashType.OUTPUT,
    bundling: {
      // local で必ずバンドルするので使われない（bundling の型上必須）。
      image: DockerImage.fromRegistry('public.ecr.aws/docker/library/node:24'),
      local: {
        tryBundle(outputDir) {
          buildSync({
            entryPoints: [BACKEND_ENTRY],
            outfile: join(outputDir, 'index.js'),
            bundle: true,
            platform: 'node',
            target: 'node24',
            format: 'cjs',
            sourcemap: true,
            // pg はオプショナルなネイティブバインディングを遅延 require するため external に残す。
            external: ['pg-native'],
            logLevel: 'warning',
          });
          return true;
        },
      },
    },
  });
}
