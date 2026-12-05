import { ArnFormat, CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  FunctionEventType,
  FunctionUrlOriginAccessControl,
  HttpVersion,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  OriginSslPolicy,
  ResponseHeadersPolicy,
  SecurityPolicyProtocol,
  Signing,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import {
  Architecture,
  CfnResourcePolicy,
  CfnWebFunction,
  CfnWebFunctionEndpoint,
  CfnWebFunctionRevision,
  Code,
  Function as LambdaFunction,
  Runtime,
} from 'aws-cdk-lib/aws-lambda';
import { LogGroup } from 'aws-cdk-lib/aws-logs';
import { CfnSubscription } from 'aws-cdk-lib/aws-pricingplanmanager';
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import type { LightAuthStack } from './auth-stack.ts';
import { CODE_KEY_PREFIX, cognitoCustomDomainName, type LightEnvConfig, webFunctionName } from './config.ts';
import {
  CLIENT_IP_HEADER,
  clientIpFunction,
  VIEWER_HOST_HEADER,
  VIEWER_PROTO_HEADER,
} from './constructs/client-ip-function.ts';
import {
  COGNITO_PASSKEY_MANAGEMENT_ENABLED_ENV,
  cognitoAppClient,
  cognitoClientSecretName,
} from './constructs/cognito-client.ts';
import { cognitoCustomDomain } from './constructs/cognito-domain.ts';
import { LIGHT_DB, type LightDataStack } from './data-stack.ts';
import { acknowledge } from './nag.ts';
import { E2E_PASSWORD_AUTH_ENV, JOB_ALLOW_SEED_ENV } from './password-login-guard.ts';

export interface LightWebStackProps extends StackProps {
  readonly config: LightEnvConfig;
  readonly data: LightDataStack;
  readonly auth: LightAuthStack;
  /** S3 key of the Lambda Web Function zip archive (`app/<sha>.zip`). */
  readonly codeKey: string;
  /** S3 key of the DB job zip archive (`app/<sha>.zip`); updated ahead of `codeKey` during migrations. */
  readonly jobCodeKey: string;
  /** Optional CloudFront WAF Web ACL ARN from LightEdgeStack (`us-east-1`). */
  readonly webAclArn?: string;
  /** Optional ACM certificate for `<domainName>` from LightEdgeStack (`us-east-1`). */
  readonly viewerCertificate?: ICertificate;
  /** Optional ACM certificate for `auth.<domainName>` from LightEdgeStack (`us-east-1`). */
  readonly authCertificate?: ICertificate;
}

/** Lambda Web Functions runtime (Node.js 26 on ARM64). */
export const WEB_RUNTIME = 'nodejs26.x';

/** Endpoint name within the Lambda Web Function. */
export const ENDPOINT_NAME = 'app';

const DB_PORT = 5432;

const SCHEMA_LAG_REASON =
  'aws-cdk-lib 2.275.0 CloudFormation-Validate schema does not yet recognize newer AWS::Lambda::WebFunction* and AWS::PricingPlanManager::Subscription resource types.';

/** Validates that a code archive key resides under `app/<name>.zip` without path traversal. */
export function isCodeKey(key: string): boolean {
  return new RegExp(`^${CODE_KEY_PREFIX}[\\w.-]+\\.zip$`).test(key) && !key.includes('..');
}

/**
 * Runtime compute, edge distribution, auth client wiring, and DB bootstrap job for the AWS Light architecture.
 *
 * Cycle-free Cognito wiring without a custom domain:
 * - `WebRevision` and `WebExecutionRole` reference only deterministic SSM parameter names (`/<prefix>/origin`,
 *   `/<prefix>/cognito-client-id`) and the deterministic Secrets Manager name (`<prefix>/cognito-client-secret`).
 * - `CognitoAppClient`, `CognitoClientSecret`, `OriginParameter`, and `CognitoClientIdParameter` are created
 *   strictly AFTER `Distribution`, preventing any CloudFormation circular dependency.
 */
export class LightWebStack extends Stack {
  constructor(scope: Construct, id: string, props: LightWebStackProps) {
    super(scope, id, props);
    const { config, data, auth } = props;
    const functionName = webFunctionName(config);
    const domain = config.domain;

    const cognitoDomain = domain ? cognitoCustomDomainName(domain) : auth.prefixDomain;
    if (!cognitoDomain) {
      throw new Error(`${id} requires either config.domain or an AuthStack prefixDomain`);
    }

    // ---- Secrets (created before WebRevision; zero cycle with Distribution) ----
    const authSecret = new Secret(this, 'BetterAuthSecret', {
      secretName: `${config.prefix}/better-auth-secret`,
      description: 'Better Auth stateless JWE cookie signing secret (BETTER_AUTH_SECRET)',
      generateSecretString: { excludePunctuation: true, passwordLength: 64 },
      removalPolicy: config.removalPolicy,
    });
    acknowledge(authSecret, {
      id: 'AwsSolutions-SMG4',
      reason: 'Better Auth JWE signing secret loaded on startup; rotate manually when invalidating stateless sessions.',
    });

    const googleOAuthSecret = config.enableGoogleOAuth
      ? new Secret(this, 'GoogleOAuthSecret', {
          secretName: `${config.prefix}/google-oauth`,
          description: 'Google OAuth 2.0 credentials JSON container (clientId, clientSecret)',
          generateSecretString: {
            secretStringTemplate: JSON.stringify({ clientId: 'CHANGE_ME' }),
            generateStringKey: 'clientSecret',
            excludePunctuation: true,
            passwordLength: 32,
          },
          removalPolicy: config.removalPolicy,
        })
      : undefined;
    if (googleOAuthSecret) {
      acknowledge(googleOAuthSecret, {
        id: 'AwsSolutions-SMG4',
        reason:
          'External Google OAuth client credentials managed in Google Cloud Console; automatic rotation does not apply.',
      });
    }

    // Deterministic parameter and secret names so WebRevision / WebExecutionRole never depend on Distribution or CognitoAppClient.
    const originParameterName = `/${config.prefix}/origin`;
    const cognitoClientIdParameterName = `/${config.prefix}/cognito-client-id`;
    const clientSecretName = cognitoClientSecretName(config.prefix);

    const originParameterArn = this.formatArn({
      service: 'ssm',
      resource: 'parameter',
      resourceName: originParameterName.slice(1),
      arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
    });
    const cognitoClientIdParameterArn = this.formatArn({
      service: 'ssm',
      resource: 'parameter',
      resourceName: cognitoClientIdParameterName.slice(1),
      arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
    });
    const cognitoClientSecretArnPattern = this.formatArn({
      service: 'secretsmanager',
      resource: 'secret',
      resourceName: `${clientSecretName}-??????`,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });

    // ---- Lambda Web Function ----
    const logGroups = ['', '.local'].map(
      (suffix, index) =>
        new LogGroup(this, index === 0 ? 'WebLogGroup' : 'WebLocalLogGroup', {
          logGroupName: `/aws/lambda/web/${functionName}${suffix}`,
          retention: config.logRetention,
          removalPolicy: config.removalPolicy,
        }),
    );

    const executionRole = new Role(this, 'WebExecutionRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: `${functionName} Lambda Web Function execution role`,
    });

    for (const logGroup of logGroups) {
      executionRole.addToPolicy(
        new PolicyStatement({
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          resources: [logGroup.logGroupArn],
        }),
      );
    }

    // Least-privilege DSQL access: runtime app connects only via `dsql:DbConnect` as the non-admin `app` role.
    executionRole.addToPolicy(
      new PolicyStatement({
        actions: ['dsql:DbConnect'],
        resources: [data.cluster.attrResourceArn],
      }),
    );

    authSecret.grantRead(executionRole);
    googleOAuthSecret?.grantRead(executionRole);

    executionRole.addToPolicy(
      new PolicyStatement({
        actions: ['ssm:GetParameter'],
        resources: domain ? [cognitoClientIdParameterArn] : [originParameterArn, cognitoClientIdParameterArn],
      }),
    );
    executionRole.addToPolicy(
      new PolicyStatement({
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: [cognitoClientSecretArnPattern],
      }),
    );

    const webFunction = new CfnWebFunction(this, 'WebFunction', { functionName });
    const dbHost = data.cluster.attrEndpoint;

    const revision = new CfnWebFunctionRevision(this, 'WebRevision', {
      functionName: webFunction.attrFunctionArn,
      description: `code ${props.codeKey}`,
      buildConfig: {
        codeConfig: { s3Object: { bucket: data.codeBucket.bucketName, key: props.codeKey } },
        runtimeConfig: { runtime: WEB_RUNTIME },
      },
      serviceConfig: {
        executionRoleArn: executionRole.roleArn,
        timeoutSeconds: config.web.timeoutSeconds,
        maxConcurrencyPerEnvironment: config.web.maxConcurrencyPerEnvironment,
        environmentVariables: {
          NODE_ENV: 'production',
          ARCHITECTURE_VARIANT: 'light',
          APP_STAGE: config.envName,
          [E2E_PASSWORD_AUTH_ENV]: config.enableE2ePasswordAuth ? 'true' : 'false',
          AUTH_ACCESS_MODE: config.authAccessMode,
          DATABASE_URL: `postgres://${LIGHT_DB.app}@${dbHost}:${DB_PORT}/${LIGHT_DB.database}?sslmode=verify-full`,
          DATABASE_AUTH: 'dsql',
          ADDRESS_HEADER: CLIENT_IP_HEADER,
          HOST_HEADER: VIEWER_HOST_HEADER,
          PROTOCOL_HEADER: VIEWER_PROTO_HEADER,
          ...(domain ? { ORIGIN: `https://${domain.domainName}` } : { ORIGIN_PARAMETER: originParameterName }),
          BETTER_AUTH_SECRET_ARN: authSecret.secretArn,
          COGNITO_CLIENT_ID_PARAMETER: cognitoClientIdParameterName,
          COGNITO_CLIENT_SECRET_ID: clientSecretName,
          COGNITO_DOMAIN: cognitoDomain,
          COGNITO_REGION: this.region,
          COGNITO_USER_POOL_ID: auth.userPool.userPoolId,
          [COGNITO_PASSKEY_MANAGEMENT_ENABLED_ENV]: 'true',
          ...(googleOAuthSecret ? { GOOGLE_OAUTH_SECRET_ARN: googleOAuthSecret.secretArn } : {}),
        },
      },
    });
    revision.node.addDependency(executionRole);

    const endpoint = new CfnWebFunctionEndpoint(this, 'WebEndpoint', {
      functionName: webFunction.attrFunctionArn,
      endpointName: ENDPOINT_NAME,
      endpointType: 'HomeRegion',
      authType: 'IamAuth',
      revisionWeights: [{ revisionId: revision.attrRevisionId, weight: 100 }],
      scalingConfig: { maxEnvironments: config.web.maxEnvironments },
      throttleConfig: { rateLimit: config.web.rateLimit },
    });

    for (const resource of [webFunction, revision, endpoint]) {
      acknowledge(resource, {
        id: 'CloudFormation-Validate::F3006',
        reason: SCHEMA_LAG_REASON,
      });
    }

    // ---- CloudFront Distribution + OAC (always-amz-auth) ----
    const cdnLogBucket = new Bucket(this, 'CdnLogBucket', {
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_PREFERRED,
      lifecycleRules: [{ expiration: Duration.days(90) }],
      removalPolicy: config.removalPolicy,
    });
    acknowledge(cdnLogBucket, {
      id: 'AwsSolutions-S1',
      reason:
        'Dedicated S3 bucket storing CloudFront access logs (access logging on the log bucket itself is not needed).',
    });

    const oac = new FunctionUrlOriginAccessControl(this, 'WebOac', {
      description: `${functionName} Lambda Web Function endpoint OAC`,
      signing: Signing.SIGV4_ALWAYS_AMZ_AUTH,
    });

    const distribution = new Distribution(this, 'Cdn', {
      comment: `${config.prefix} app`,
      defaultBehavior: {
        origin: new HttpOrigin(endpoint.attrDomainName, {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          originSslProtocols: [OriginSslPolicy.TLS_V1_2],
          originAccessControlId: oac.originAccessControlId,
          readTimeout: Duration.seconds(Math.min(config.web.timeoutSeconds, 60)),
        }),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: AllowedMethods.ALLOW_ALL,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        functionAssociations: [{ eventType: FunctionEventType.VIEWER_REQUEST, function: clientIpFunction(this) }],
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
      },
      domainNames: domain ? [domain.domainName] : undefined,
      certificate: props.viewerCertificate,
      minimumProtocolVersion: domain ? SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
      httpVersion: HttpVersion.HTTP2_AND_3,
      webAclId: props.webAclArn,
      enableLogging: true,
      logBucket: cdnLogBucket,
      logFilePrefix: 'cloudfront/',
    });

    acknowledge(distribution, {
      id: 'AwsSolutions-CFR1',
      reason:
        'Geo restriction is configured optionally via WAF AllowedCountriesOnly (config.waf.allowedCountries) or intentionally open for global access.',
    });
    if (config.wafMode === 'none') {
      acknowledge(distribution, {
        id: 'AwsSolutions-CFR2',
        reason:
          "Default wafMode='none' omits Pay-as-you-go AWS WAF ($5+/month) to stay within the <$10/month Light budget; opt into wafMode='flat-rate-free' or 'pay-as-you-go' to attach WAF.",
      });
    }
    if (!domain) {
      acknowledge(distribution, {
        id: 'AwsSolutions-CFR4',
        reason:
          'CloudFront default *.cloudfront.net certificate does not support setting MinimumProtocolVersion; configure config.domain to enforce TLSv1.2_2021.',
      });
    }

    // CloudFront Flat-Rate Free plan subscription (attaches distribution + WAF Web ACL at $0/month).
    if (config.wafMode === 'flat-rate-free') {
      if (!props.webAclArn) {
        throw new Error(`${id} requires webAclArn from LightEdgeStack when wafMode is 'flat-rate-free'`);
      }
      const subscription = new CfnSubscription(this, 'CloudFrontFlatRateFreeSubscription', {
        planFamily: 'CloudFront',
        planTier: 'FREE',
        usageLevel: 'DEFAULT',
        resourceArns: [distribution.distributionArn, props.webAclArn],
      });
      acknowledge(subscription, {
        id: 'CloudFormation-Validate::F3006',
        reason: SCHEMA_LAG_REASON,
      });
    }

    // Lock the Lambda Web Function endpoint exclusively to this CloudFront distribution (Allow + explicit Deny).
    new CfnResourcePolicy(this, 'WebResourcePolicy', {
      resourceArn: webFunction.attrFunctionArn,
      policyDocument: {
        Version: '2012-10-17',
        Statement: [
          {
            Sid: 'AllowCloudFrontOACAccess',
            Effect: 'Allow',
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Action: 'lambda:InvokeWebFunctionEndpoint',
            Resource: endpoint.attrEndpointArn,
            Condition: { StringEquals: { 'aws:SourceArn': distribution.distributionArn } },
          },
          {
            Sid: 'DenyInvokeNotFromThisDistribution',
            Effect: 'Deny',
            Principal: '*',
            Action: 'lambda:InvokeWebFunctionEndpoint',
            Resource: endpoint.attrEndpointArn,
            Condition: { StringNotEquals: { 'aws:SourceArn': distribution.distributionArn } },
          },
        ],
      },
    });

    // ---- Public Origin, Optional Custom Domain & Cognito App Client (post-Distribution, zero cycle) ----
    let origin: string;
    if (domain) {
      const zone = HostedZone.fromHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: domain.hostedZoneId,
        zoneName: domain.zoneName,
      });
      const aliasRecord = new ARecord(this, 'AliasRecord', {
        zone,
        recordName: domain.domainName,
        target: RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
      new AaaaRecord(this, 'AliasRecordIpv6', {
        zone,
        recordName: domain.domainName,
        target: RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
      origin = `https://${domain.domainName}`;

      if (auth.prefixDomain) {
        throw new Error(
          `${id} received an AuthStack with a prefix domain even though config.domain is set; synthesize AuthStack with the same domain.`,
        );
      }
      if (!props.authCertificate) {
        throw new Error(`${id} requires authCertificate from LightEdgeStack when config.domain is set`);
      }

      cognitoCustomDomain(this, {
        userPool: auth.userPool,
        domainName: cognitoCustomDomainName(domain),
        certificate: props.authCertificate,
        zone,
        parentRecord: aliasRecord,
      });
    } else {
      origin = `https://${distribution.distributionDomainName}`;
    }

    new StringParameter(this, 'OriginParameter', {
      parameterName: originParameterName,
      stringValue: origin,
      description: `${functionName} public origin URL loaded at runtime when no custom domain is configured`,
    });

    const cognito = cognitoAppClient(this, {
      prefix: config.prefix,
      userPool: auth.userPool,
      origin,
      removalPolicy: config.removalPolicy,
    });

    new StringParameter(this, 'CognitoClientIdParameter', {
      parameterName: cognitoClientIdParameterName,
      stringValue: cognito.clientId,
      description: `${functionName} Cognito App Client ID loaded at runtime to avoid CloudFormation cycles`,
    });

    // ---- Deploy-Time DB Bootstrap & Migration Job (Lambda Event Function, outside VPC) ----
    const jobLogGroup = new LogGroup(this, 'DbJobLogGroup', {
      logGroupName: `/aws/lambda/${config.prefix}-db-job`,
      retention: config.logRetention,
      removalPolicy: config.removalPolicy,
    });

    const jobRole = new Role(this, 'JobRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: `${config.prefix} Aurora DSQL bootstrap and migration job role`,
    });
    jobRole.addToPolicy(
      new PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [jobLogGroup.logGroupArn],
      }),
    );
    jobRole.addToPolicy(
      new PolicyStatement({
        actions: ['dsql:DbConnectAdmin'],
        resources: [data.cluster.attrResourceArn],
      }),
    );

    const jobFunction = new LambdaFunction(this, 'DbJob', {
      functionName: `${config.prefix}-db-job`,
      description: 'Aurora DSQL bootstrap (app role + AWS IAM GRANT) and schema migration job',
      runtime: Runtime.NODEJS_26_X,
      architecture: Architecture.ARM_64,
      code: Code.fromBucketV2(data.codeBucket, props.jobCodeKey),
      handler: 'job.handler',
      timeout: Duration.minutes(5),
      memorySize: 512,
      role: jobRole,
      logGroup: jobLogGroup,
      environment: {
        DSQL_ENDPOINT: dbHost,
        APP_IAM_ROLE_ARN: executionRole.roleArn,
        [JOB_ALLOW_SEED_ENV]: config.enableE2ePasswordAuth ? 'true' : 'false',
        APP_STAGE: config.envName,
      },
    });
    jobFunction.node.addDependency(jobRole);

    acknowledge(data.codeBucket, {
      id: 'Annotation::@aws-cdk/aws-lambda:codeFromBucketObjectVersionNotSpecified',
      reason:
        'Each release uses an immutable commit-SHA S3 key (app/<sha>.zip), so updating the key always updates the function.',
    });

    // ---- Stack Outputs ----
    const output = (key: string, value: string) => new CfnOutput(this, key, { value });
    output('Url', origin);
    output('DistributionId', distribution.distributionId);
    output('WebFunctionName', functionName);
    output('EndpointName', ENDPOINT_NAME);
    output('EndpointDomainName', endpoint.attrDomainName);
    output('RevisionId', revision.attrRevisionId);
    output('CodeKey', props.codeKey);
    output('JobCodeKey', props.jobCodeKey);
    output('JobFunctionName', jobFunction.functionName);
    output('CognitoClientId', cognito.clientId);
    output('CognitoDomain', cognitoDomain);
  }
}
