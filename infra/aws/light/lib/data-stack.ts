import { ArnFormat, CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnCluster } from 'aws-cdk-lib/aws-dsql';
import { PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { CODE_KEY_PREFIX, codeBucketName, type LightEnvConfig, webFunctionName } from './config.ts';
import { acknowledge } from './nag.ts';

export interface LightDataStackProps extends StackProps {
  readonly config: LightEnvConfig;
}

/**
 * Aurora DSQL database and role conventions.
 * DSQL clusters provide a single database (`postgres`) with a built-in `admin` role (`dsql:DbConnectAdmin`).
 * The deploy-time DB job creates the least-privilege `app` role (`dsql:DbConnect`) for table DML only.
 */
export const LIGHT_DB = { database: 'postgres', admin: 'admin', app: 'app' } as const;

/**
 * Stateful Light data resources:
 * - Single-region Amazon Aurora DSQL cluster (public TLS endpoint, IAM auth only, zero VPC/NAT).
 * - Versioned S3 deployment code bucket scoped exclusively to this environment's Lambda Web Function revisions.
 */
export class LightDataStack extends Stack {
  readonly cluster: CfnCluster;
  readonly codeBucket: Bucket;

  constructor(scope: Construct, id: string, props: LightDataStackProps) {
    super(scope, id, props);
    const { config } = props;

    this.cluster = new CfnCluster(this, 'Cluster', {
      deletionProtectionEnabled: config.dsql.deletionProtection,
      tags: [{ key: 'Name', value: `${config.prefix}-db` }],
    });
    this.cluster.applyRemovalPolicy(config.removalPolicy);

    this.codeBucket = new Bucket(this, 'CodeBucket', {
      bucketName: codeBucketName(config, this.account, this.region),
      versioned: true,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: config.removalPolicy,
    });

    // Lambda Web Functions read code archives via the lambda.amazonaws.com service principal.
    // Scope read access strictly to this account and this Web Function's revisions.
    this.codeBucket.addToResourcePolicy(
      new PolicyStatement({
        sid: 'AllowLambdaWebFunctionCodeAccess',
        principals: [new ServicePrincipal('lambda.amazonaws.com')],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.codeBucket.arnForObjects(`${CODE_KEY_PREFIX}*`)],
        conditions: {
          ArnLike: {
            'aws:SourceArn': this.formatArn({
              service: 'lambda',
              resource: 'web-function',
              resourceName: `${webFunctionName(config)}/revision/*`,
              arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
            }),
          },
          StringEquals: {
            'aws:SourceAccount': this.account,
          },
        },
      }),
    );

    acknowledge(this.codeBucket, {
      id: 'AwsSolutions-S1',
      reason:
        'CodeBucket stores only deployment zip archives read by Lambda Web Functions; enable CloudTrail S3 data events if object-level audit logs are needed.',
    });

    new CfnOutput(this, 'CodeBucketName', { value: this.codeBucket.bucketName });
    new CfnOutput(this, 'ClusterIdentifier', { value: this.cluster.attrIdentifier });
    new CfnOutput(this, 'ClusterEndpoint', { value: this.cluster.attrEndpoint });
  }
}
