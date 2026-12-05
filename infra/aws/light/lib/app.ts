import { type App, AspectPriority, Aspects, type Stack, Tags, Validations } from 'aws-cdk-lib';
import { BUNDLING_STACKS } from 'aws-cdk-lib/cx-api';
import { AwsSolutionsChecks } from 'cdk-nag';
import { LightAuthStack } from './auth-stack.ts';
import { BudgetStack } from './budget-stack.ts';
import {
  EDGE_REGION,
  isPlaceholderRepository,
  placeholderRepositoryError,
  resolveConfig,
  UNSET_CODE_KEY,
} from './config.ts';
import { LightDataStack } from './data-stack.ts';
import { LightEdgeStack } from './edge-stack.ts';
import { GithubOidcStack } from './github-oidc-stack.ts';
import { markStackEnvironment, PasswordLoginGuard } from './password-login-guard.ts';
import { isCodeKey, LightWebStack } from './web-stack.ts';

/**
 * Assembles the standalone AWS Light CDK application (scale-to-zero serverless architecture).
 *
 * Stacks:
 * - `<StackPrefix>Data` (`ap-northeast-1`): Aurora DSQL cluster + versioned S3 CodeBucket
 * - `<StackPrefix>Edge` (`us-east-1`, optional): CloudFront WAFv2 Web ACL and/or ACM certificates
 *   (created only when `wafMode !== 'none'` or `domain` is configured)
 * - `<StackPrefix>Auth` (`ap-northeast-1`): Amazon Cognito User Pool (Essentials, MFA required: TOTP + Passkey)
 * - `<StackPrefix>Web` (`ap-northeast-1`): Lambda Web Function + CloudFront OAC + Cognito App Client + DB Job
 * - `<StackPrefix>Budget` (`ap-northeast-1`): AWS Budgets monthly alert guardrail ($10 default)
 * - `<StackPrefix>GithubOidc` (`ap-northeast-1`, optional): Keyless GitHub Actions OIDC deploy role
 *   (skipped while `githubRepository` is the placeholder; fails if explicitly targeted with placeholder)
 */
export function buildApp(app: App): App {
  const context = (key: string) => app.node.tryGetContext(key) as string | undefined;
  const config = resolveConfig(context);
  const account = context('account') ?? process.env.CDK_DEFAULT_ACCOUNT;
  const env = { account, region: config.region };

  const resolveCodeKey = (key: string, fallback: string): string => {
    const value = context(key) || fallback;
    if (value !== UNSET_CODE_KEY && !isCodeKey(value)) {
      throw new Error(`${key} must match app/<name>.zip without path traversal (got ${value})`);
    }
    return value;
  };
  const codeKey = resolveCodeKey('codeKey', UNSET_CODE_KEY);
  const jobCodeKey = resolveCodeKey('jobCodeKey', codeKey);

  const data = new LightDataStack(app, `${config.stackPrefix}Data`, { env, config });

  const needsEdge = config.wafMode !== 'none' || Boolean(config.domain);
  const edge = needsEdge
    ? new LightEdgeStack(app, `${config.stackPrefix}Edge`, {
        env: { account, region: EDGE_REGION },
        config,
      })
    : undefined;

  const auth = new LightAuthStack(app, `${config.stackPrefix}Auth`, { env, config });

  const web = new LightWebStack(app, `${config.stackPrefix}Web`, {
    env,
    config,
    data,
    auth,
    codeKey,
    jobCodeKey,
    webAclArn: edge?.webAclArn,
    viewerCertificate: edge?.certificate,
    authCertificate: edge?.authCertificate,
  });

  const budget = new BudgetStack(app, `${config.stackPrefix}Budget`, { env, config });

  const stacks: Stack[] = [data, ...(edge ? [edge] : []), auth, web, budget];

  const githubOidcName = `${config.stackPrefix}GithubOidc`;
  if (!isPlaceholderRepository(config.github.repository)) {
    stacks.push(
      new GithubOidcStack(app, githubOidcName, {
        env,
        config,
        existingProviderArn: context('githubOidcProviderArn'),
      }),
    );
  } else if ((app.node.tryGetContext(BUNDLING_STACKS) as string[] | undefined)?.includes(githubOidcName)) {
    throw placeholderRepositoryError(githubOidcName);
  }

  for (const stack of stacks) {
    Tags.of(stack).add('Project', config.prefix);
    markStackEnvironment(stack, config.envName);
  }

  Tags.of(app).add('Environment', config.envName);
  Tags.of(app).add('ManagedBy', 'cdk');

  Aspects.of(app).add(new PasswordLoginGuard(), { priority: AspectPriority.READONLY });
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app));

  return app;
}
