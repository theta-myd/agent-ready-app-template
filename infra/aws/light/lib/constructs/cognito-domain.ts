import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import { type IUserPool, ManagedLoginVersion, UserPoolDomain } from 'aws-cdk-lib/aws-cognito';
import { ARecord, type IHostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import type { Construct, IConstruct } from 'constructs';

export interface CognitoCustomDomainProps {
  readonly userPool: IUserPool;
  readonly domainName: string;
  readonly certificate: ICertificate;
  readonly zone: IHostedZone;
  /** Parent domain A record required by Cognito before creating the custom domain. */
  readonly parentRecord: IConstruct;
}

export interface CognitoCustomDomainResult {
  readonly domain: UserPoolDomain;
  readonly alias: ARecord;
}

/**
 * Provisions a Cognito Managed Login v2 custom domain (`auth.<domainName>`) and its Route 53 A alias,
 * strictly ordered after the parent application A record to satisfy Cognito prerequisites.
 */
export function cognitoCustomDomain(scope: Construct, props: CognitoCustomDomainProps): CognitoCustomDomainResult {
  const domain = new UserPoolDomain(scope, 'CognitoCustomDomain', {
    userPool: props.userPool,
    customDomain: {
      domainName: props.domainName,
      certificate: props.certificate,
    },
    managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
  });
  domain.node.addDependency(props.parentRecord);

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
