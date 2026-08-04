import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  HttpMethods,
  type IBucket,
} from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';

export interface FilesProps {
  /** 論理環境名（例: `dev`、`prod`）。 */
  readonly stage: string;
  /** CORS の許可オリジン（フロントエンドの URL）。ブラウザ ⇄ S3 の直 PUT/GET がこのアプリで
   * 唯一のクロスオリジン境界になる（docs/adr/0002-presigned-direct-s3-transfer.md）。 */
  readonly appUrl: string;
}

/**
 * ファイル管理機能（docs/specs/file-storage.md）のファイル実体用 S3 バケット。
 * presigned URL でブラウザと直結するため CORS 設定を持つ。
 */
export class Files extends Construct {
  /** ファイル実体を置くバケット。 */
  readonly bucket: IBucket;

  constructor(scope: Construct, id: string, props: FilesProps) {
    super(scope, id);

    const isProd = props.stage === 'prod';

    this.bucket = new Bucket(this, 'Bucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !isProd,
      cors: [
        {
          allowedOrigins: [props.appUrl],
          allowedMethods: [HttpMethods.PUT, HttpMethods.GET, HttpMethods.HEAD],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
        },
      ],
      lifecycleRules: [
        // マルチパートアップロードは今回使わないが、課金事故の保険として最初から入れておく。
        { abortIncompleteMultipartUploadAfter: Duration.days(7) },
      ],
    });
  }
}
