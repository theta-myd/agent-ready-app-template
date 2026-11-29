import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import { type IUserPool, ManagedLoginVersion, UserPoolDomain } from 'aws-cdk-lib/aws-cognito';
import { ARecord, type IHostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import type { Construct, IConstruct } from 'constructs';

export interface CognitoCustomDomainProps {
  readonly userPool: IUserPool;
  /** Custom domain host (`auth.<domain>`). */
  readonly domainName: string;
  /** ACM certificate in `us-east-1` (`EdgeStack.authCertificate`). */
  readonly certificate: ICertificate;
  readonly zone: IHostedZone;
  /**
   * Parent Route 53 A record (`<domain>`). Cognito validates that the parent domain
   * resolves to an A record before creating `auth.<domain>`.
   */
  readonly parentRecord: IConstruct;
}

export interface CognitoCustomDomainResult {
  readonly domain: UserPoolDomain;
  readonly alias: ARecord;
}

/**
 * Provision the Cognito Managed Login v2 custom domain (`auth.<domain>`) and its
 * Route 53 alias record inside ServiceStack so creation cleanly follows the parent
 * application A record without cross-stack circular dependencies.
 */
export function cognitoCustomDomain(scope: Construct, props: CognitoCustomDomainProps): CognitoCustomDomainResult {
  const domain = new UserPoolDomain(scope, 'CognitoCustomDomain', {
    userPool: props.userPool,
    customDomain: { domainName: props.domainName, certificate: props.certificate },
    managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
  });
  domain.node.addDependency(props.parentRecord);

  // Bind directly to CloudFrontDistribution attribute so no Lambda custom resource is emitted.
  const alias = new ARecord(scope, 'CognitoCustomDomainAlias', {
    zone: props.zone,
    recordName: props.domainName,
    target: RecordTarget.fromAlias({
      bind: () => ({
        dnsName: domain.cloudFrontEndpoint,
        hostedZoneId: CloudFrontTarget.getHostedZoneId(scope),
      }),
    }),
  });

  return { domain, alias };
}
