import type { RemovalPolicy } from 'aws-cdk-lib';
import { LogGroup, type RetentionDays } from 'aws-cdk-lib/aws-logs';
import { CfnLoggingConfiguration, CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import type { WafMode } from '../config.ts';

export interface WebAclProps {
  readonly prefix: string;
  readonly scope: 'CLOUDFRONT' | 'REGIONAL';
  readonly wafMode: Exclude<WafMode, 'none'>;
  readonly rateLimitPer5Min: number;
  readonly allowedCountries?: string[];
  readonly logRetention: RetentionDays;
  readonly removalPolicy: RemovalPolicy;
}

type Rule = CfnWebACL.RuleProperty;

/** CloudFront Flat-Rate Free plan enforces a strict 5-rule ceiling and disallows Rule Groups. */
export const FLAT_RATE_FREE_MAX_RULES = 5;

/** Headers containing session cookies or bearer tokens redacted from WAF logs and sampled requests. */
export const REDACTED_HEADERS = ['cookie', 'authorization'] as const;

const visibility = (metricName: string) => ({
  cloudWatchMetricsEnabled: true,
  sampledRequestsEnabled: true,
  metricName,
});

const managedRuleGroup = (priority: number, name: string): Rule => ({
  name,
  priority,
  overrideAction: { none: {} },
  statement: { managedRuleGroupStatement: { vendorName: 'AWS', name } },
  visibilityConfig: visibility(name),
});

/**
 * CloudFront-scoped AWS WAFv2 Web ACL with dual-layer header redaction (`dataProtectionConfig`
 * for sampled requests/logs and `CfnLoggingConfiguration.redactedFields` for full header omission in logs).
 *
 * - `flat-rate-free`: Respects CloudFront Flat-Rate Free plan limits (max 5 custom rules, no Rule Groups).
 * - `pay-as-you-go`: Adds AWS Managed Rule Groups alongside rate limiting and optional geo allowlist.
 */
export class WebAcl extends Construct {
  readonly webAcl: CfnWebACL;

  constructor(scope: Construct, id: string, props: WebAclProps) {
    super(scope, id);

    const rules: Rule[] = [];

    if (props.wafMode === 'pay-as-you-go') {
      rules.push(
        managedRuleGroup(0, 'AWSManagedRulesAmazonIpReputationList'),
        managedRuleGroup(1, 'AWSManagedRulesCommonRuleSet'),
        managedRuleGroup(2, 'AWSManagedRulesKnownBadInputsRuleSet'),
      );
    }

    rules.push({
      name: 'RateLimitPerIp',
      priority: 10,
      action: { block: {} },
      statement: {
        rateBasedStatement: {
          aggregateKeyType: 'IP',
          limit: props.rateLimitPer5Min,
        },
      },
      visibilityConfig: visibility('RateLimitPerIp'),
    });

    if (props.allowedCountries?.length) {
      rules.push({
        name: 'AllowedCountriesOnly',
        priority: 20,
        action: { block: {} },
        statement: {
          notStatement: {
            statement: {
              geoMatchStatement: {
                countryCodes: props.allowedCountries,
              },
            },
          },
        },
        visibilityConfig: visibility('AllowedCountriesOnly'),
      });
    }

    if (props.wafMode === 'flat-rate-free' && rules.length > FLAT_RATE_FREE_MAX_RULES) {
      throw new Error(
        `CloudFront Flat-Rate Free plan allows at most ${FLAT_RATE_FREE_MAX_RULES} WAF rules (got ${rules.length})`,
      );
    }

    this.webAcl = new CfnWebACL(this, 'WebAcl', {
      scope: props.scope,
      defaultAction: { allow: {} },
      rules,
      visibilityConfig: visibility(`${props.prefix}-web-acl`),
      dataProtectionConfig: {
        dataProtections: [
          {
            action: 'SUBSTITUTION',
            field: {
              fieldType: 'SINGLE_HEADER',
              fieldKeys: [...REDACTED_HEADERS],
            },
          },
        ],
      },
    });

    // AWS WAF requires CloudWatch log group names to begin with `aws-waf-logs-`.
    const logGroup = new LogGroup(this, 'LogGroup', {
      logGroupName: `aws-waf-logs-${props.prefix}`,
      retention: props.logRetention,
      removalPolicy: props.removalPolicy,
    });

    new CfnLoggingConfiguration(this, 'Logging', {
      resourceArn: this.webAcl.attrArn,
      logDestinationConfigs: [logGroup.logGroupArn],
      redactedFields: REDACTED_HEADERS.map((name) => ({ singleHeader: { Name: name } })),
    });
  }
}
