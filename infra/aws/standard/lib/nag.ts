import { Token, Validations } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';

/**
 * Acknowledge a cdk-nag (v3 CDK Validations) finding on a specific construct with an explicit rationale.
 *
 * When a rule emits per-resource findings containing `[` (for example `AwsSolutions-IAM5[Resource::...]`),
 * CDK Validations requires the plugin prefix `AwsSolutions::` so the rule ID is unambiguous.
 */
export function acknowledge(scope: IConstruct, ...items: { id: string; reason: string }[]): void {
  Validations.of(scope).acknowledge(
    ...items.map(({ id, reason }) => ({
      id: id.includes('[') ? `AwsSolutions::${id}` : id,
      reason,
    })),
  );
}

/**
 * Format an AWS account ID for cdk-nag IAM5 finding acknowledgements.
 * When the account is unresolved during environment-agnostic synthesis, cdk-nag renders `<AWS::AccountId>`.
 */
export function nagAccount(account: string): string {
  return Token.isUnresolved(account) ? '<AWS::AccountId>' : account;
}
