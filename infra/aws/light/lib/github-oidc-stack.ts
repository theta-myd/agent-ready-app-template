import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  type IOidcProvider,
  OidcProviderNative,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
} from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import {
  CODE_KEY_PREFIX,
  codeBucketName,
  EDGE_REGION,
  isPlaceholderRepository,
  type LightEnvConfig,
  placeholderRepositoryError,
} from './config.ts';
import { acknowledge, nagAccount } from './nag.ts';

export interface GithubOidcStackProps extends StackProps {
  readonly config: LightEnvConfig;
  /**
   * Existing GitHub OIDC provider ARN in this AWS account.
   * When omitted, this stack provisions the account-level OIDC provider with `RemovalPolicy.RETAIN`.
   */
  readonly existingProviderArn?: string;
}

/**
 * Keyless GitHub Actions OIDC provider and least-privilege deploy role for AWS Light.
 *
 * Trusts ONLY the configured repository (`github.repositoryId` if set, otherwise `github.repository`)
 * scoped strictly to the target GitHub Actions environment (`repo:<repo>:environment:<env>`).
 */
export class GithubOidcStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubOidcStackProps) {
    super(scope, id, props);
    const { config } = props;

    if (isPlaceholderRepository(config.github.repository)) {
      throw placeholderRepositoryError(id);
    }

    const { account, region } = this;
    const host = config.github.oidcHost;

    let provider: IOidcProvider;
    if (props.existingProviderArn) {
      if (!props.existingProviderArn.endsWith(`:oidc-provider/${host}`)) {
        throw new Error(`githubOidcProviderArn must match OIDC host ${host} (got ${props.existingProviderArn})`);
      }
      provider = OidcProviderNative.fromOidcProviderArn(this, 'Provider', props.existingProviderArn);
    } else {
      const created = new OidcProviderNative(this, 'Provider', {
        url: `https://${host}`,
        clientIds: ['sts.amazonaws.com'],
      });
      created.applyRemovalPolicy(RemovalPolicy.RETAIN);
      provider = created;
    }

    const subject = `repo:${config.github.repositoryId ?? config.github.repository}:environment:${config.github.environment}`;
    const role = new Role(this, 'DeployRole', {
      roleName: `${config.prefix}-github-deploy`,
      description: `GitHub Actions keyless OIDC deploy role (${subject})`,
      assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${host}:aud`]: 'sts.amazonaws.com',
          [`${host}:sub`]: subject,
        },
      }),
    });

    const wildcardResources = (acct: string) => ({
      stacks: [region, EDGE_REGION].map((r) => `arn:aws:cloudformation:${r}:${acct}:stack/${config.stackPrefix}*/*`),
      codeObjects: `arn:aws:s3:::${codeBucketName(config, acct, region)}/${CODE_KEY_PREFIX}*`,
    });
    const arns = wildcardResources(account);
    const bucketArn = `arn:aws:s3:::${codeBucketName(config, account, region)}`;

    // Assume CDK bootstrap roles in app region and us-east-1 (EdgeStack).
    role.addToPolicy(
      new PolicyStatement({
        sid: 'AssumeCdkBootstrapRoles',
        actions: ['sts:AssumeRole'],
        resources: [region, EDGE_REGION].flatMap((r) =>
          ['deploy', 'file-publishing', 'image-publishing', 'lookup'].map(
            (kind) => `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-role-${account}-${r}`,
          ),
        ),
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'ReadStackOutputs',
        actions: ['cloudformation:DescribeStacks'],
        resources: arns.stacks,
      }),
    );

    // Upload immutable commit-SHA zip archives to LightDataStack CodeBucket.
    role.addToPolicy(
      new PolicyStatement({
        sid: 'UploadCodeArchives',
        actions: ['s3:PutObject', 's3:GetObject', 's3:AbortMultipartUpload'],
        resources: [arns.codeObjects],
      }),
    );
    role.addToPolicy(
      new PolicyStatement({
        sid: 'ListCodeBucket',
        actions: ['s3:ListBucket'],
        resources: [bucketArn],
      }),
    );

    // Invoke deploy-time Aurora DSQL bootstrap & migration job.
    role.addToPolicy(
      new PolicyStatement({
        sid: 'InvokeDbJob',
        actions: ['lambda:InvokeFunction'],
        resources: [`arn:aws:lambda:${region}:${account}:function:${config.prefix}-db-job`],
      }),
    );

    const nag = wildcardResources(nagAccount(account));
    acknowledge(
      role,
      ...nag.stacks.map((stackArn) => ({
        id: `AwsSolutions-IAM5[Resource::${stackArn}]`,
        reason: 'Allows reading CloudFormation stack outputs scoped strictly to this environment stack prefix.',
      })),
      {
        id: `AwsSolutions-IAM5[Resource::${nag.codeObjects}]`,
        reason: 'Allows uploading immutable app/<sha>.zip deployment archives to the Light CodeBucket prefix.',
      },
    );

    new CfnOutput(this, 'DeployRoleArn', {
      value: role.roleArn,
      description: 'Store in GitHub Actions environment secret/variable AWS_ROLE_TO_ASSUME',
    });
  }
}
