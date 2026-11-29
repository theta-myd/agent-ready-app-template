import { Token, Validations } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';

/**
 * Registers documented cdk-nag (v3 Validations) or CloudFormation-Validate acknowledgements on a construct.
 * Rule-specific findings containing `[...]` are prefixed with `AwsSolutions::` so CDK matches the exact plugin rule ID.
 */
export function acknowledge(scope: IConstruct, ...items: { id: string; reason: string }[]): void {
  Validations.of(scope).acknowledge(
    ...items.map(({ id, reason }) => ({
      id: id.includes('[') && !id.startsWith('AwsSolutions::') ? `AwsSolutions::${id}` : id,
      reason,
    })),
  );
}

/**
 * Formats the account segment used inside AwsSolutions-IAM5 finding IDs.
 * Unresolved CDK tokens appear as `<AWS::AccountId>` in cdk-nag findings.
 */
export function nagAccount(account: string): string {
  return Token.isUnresolved(account) ? '<AWS::AccountId>' : account;
}
