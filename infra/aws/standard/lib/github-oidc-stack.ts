import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  type IOidcProvider,
  OidcProviderNative,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
} from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { EDGE_REGION, type EnvConfig, isPlaceholderRepository, placeholderRepositoryError } from './config.ts';
import { acknowledge, nagAccount } from './nag.ts';

/** One-off ECS task families permitted for `ecs:RunTask` by the GitHub Actions deploy role. */
const JOB_TASKS = ['db-bootstrap', 'api-migrate'] as const;

export interface GithubOidcStackProps extends StackProps {
  readonly config: EnvConfig;
  readonly serviceStackName: string;
  /** Optional ARN of an existing GitHub OIDC provider in this AWS account (one per issuer URL per account). */
  readonly existingProviderArn?: string;
}

/**
 * Keyless GitHub Actions OIDC identity provider and least-privilege deploy role scoped strictly to
 * `repo:<repositoryId ?? repository>:environment:<env>`. Refuses to synthesize if `github.repository`
 * is still set to `PLACEHOLDER_REPOSITORY`.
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
      description: `Keyless GitHub Actions deploy role (${subject})`,
      assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${host}:aud`]: 'sts.amazonaws.com',
          [`${host}:sub`]: subject,
        },
      }),
    });

    const wildcard = (acct: string) => ({
      stacks: [region, EDGE_REGION].map((r) => `arn:aws:cloudformation:${r}:${acct}:stack/${config.stackPrefix}*/*`),
      jobTaskDefinitions: JOB_TASKS.map(
        (name) => `arn:aws:ecs:${region}:${acct}:task-definition/${config.prefix}-${name}:*`,
      ),
      tasks: `arn:aws:ecs:${region}:${acct}:task/${config.prefix}/*`,
      taskRoles: `arn:aws:iam::${acct}:role/${props.serviceStackName}-*`,
    });
    const arns = wildcard(account);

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

    role.addToPolicy(
      new PolicyStatement({
        sid: 'EcrLogin',
        actions: ['ecr:GetAuthorizationToken'],
        resources: ['*'],
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'EcrPush',
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:BatchGetImage',
          'ecr:CompleteLayerUpload',
          'ecr:DescribeImages',
          'ecr:GetDownloadUrlForLayer',
          'ecr:InitiateLayerUpload',
          'ecr:PutImage',
          'ecr:UploadLayerPart',
        ],
        resources: ['app', 'api'].map((name) => `arn:aws:ecr:${region}:${account}:repository/${config.prefix}-${name}`),
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'EcsRunTask',
        actions: ['ecs:RunTask'],
        resources: arns.jobTaskDefinitions,
        conditions: { ArnEquals: { 'ecs:cluster': `arn:aws:ecs:${region}:${account}:cluster/${config.prefix}` } },
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'EcsTasks',
        actions: ['ecs:DescribeTasks', 'ecs:StopTask'],
        resources: [arns.tasks],
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'EcsDescribeServices',
        actions: ['ecs:DescribeServices'],
        resources: ['api', 'app'].map((name) => `arn:aws:ecs:${region}:${account}:service/${config.prefix}/${name}`),
      }),
    );

    role.addToPolicy(
      new PolicyStatement({
        sid: 'PassTaskRoles',
        actions: ['iam:PassRole'],
        resources: [arns.taskRoles],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
      }),
    );

    const nag = wildcard(nagAccount(account));
    acknowledge(
      role,
      {
        id: 'AwsSolutions-IAM5[Resource::*]',
        reason: 'ecr:GetAuthorizationToken does not support resource-level ARN restrictions.',
      },
      ...nag.stacks.map((stackArn) => ({
        id: `AwsSolutions-IAM5[Resource::${stackArn}]`,
        reason: 'Read-only cloudformation:DescribeStacks scoped strictly to this environment stack prefix.',
      })),
      ...nag.jobTaskDefinitions.map((taskDefArn) => ({
        id: `AwsSolutions-IAM5[Resource::${taskDefArn}]`,
        reason: 'Allows running any revision of the one-off migration task definitions conditioned on cluster ARN.',
      })),
      {
        id: `AwsSolutions-IAM5[Resource::${nag.tasks}]`,
        reason: 'ECS task IDs are generated dynamically by RunTask and scoped to this environment cluster.',
      },
      {
        id: `AwsSolutions-IAM5[Resource::${nag.taskRoles}]`,
        reason: 'Scoped to ServiceStack-generated IAM roles with iam:PassedToService=ecs-tasks.amazonaws.com.',
      },
    );

    new CfnOutput(this, 'DeployRoleArn', {
      value: role.roleArn,
      description: 'Set as GitHub Environment secret/variable AWS_ROLE_TO_ASSUME',
    });
  }
}
