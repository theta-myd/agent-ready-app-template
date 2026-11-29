import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  AccountRecovery,
  type CfnUserPool,
  FeaturePlan,
  ManagedLoginVersion,
  Mfa,
  PasskeyUserVerification,
  UserPool,
} from 'aws-cdk-lib/aws-cognito';
import type { Construct } from 'constructs';
import type { EnvConfig } from './config.ts';
import { acknowledge } from './nag.ts';

export interface AuthStackProps extends StackProps {
  readonly config: EnvConfig;
}

/**
 * Stateful Amazon Cognito User Pool kept separate from `ServiceStack` so service redeploys never delete users.
 *
 * Security posture:
 * - Essentials plan (10,000 MAU free tier) with self-signup disabled (`admin-create-user` only)
 * - MFA required: TOTP (`otp: true`, no SMS cost/role) + Passkey (`MULTI_FACTOR_WITH_USER_VERIFICATION` + UV required)
 * - Prefix domain (`<prefix>-<account>.auth.<region>.amazoncognito.com`) created ONLY when no custom domain is set;
 *   when `config.domain` is set, `ServiceStack` creates `auth.<domain>` after the parent Route 53 alias.
 */
export class AuthStack extends Stack {
  readonly userPool: UserPool;
  readonly prefixDomain?: string;

  constructor(scope: Construct, id: string, props: AuthStackProps) {
    super(scope, id, props);
    const { config } = props;

    this.userPool = new UserPool(this, 'UserPool', {
      userPoolName: `${config.prefix}-users`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      featurePlan: FeaturePlan.ESSENTIALS,
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        tempPasswordValidity: Duration.days(7),
      },
      mfa: Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      signInPolicy: { allowedFirstAuthFactors: { password: true, passkey: true } },
      passkeyUserVerification: PasskeyUserVerification.REQUIRED,
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      deletionProtection: config.removalPolicy === RemovalPolicy.RETAIN,
      removalPolicy: config.removalPolicy,
    });

    // Allow verified Passkeys to satisfy MFA directly in an MFA-required User Pool.
    (this.userPool.node.defaultChild as CfnUserPool).webAuthnFactorConfiguration =
      'MULTI_FACTOR_WITH_USER_VERIFICATION';

    acknowledge(this.userPool, {
      id: 'AwsSolutions-COG8',
      reason: 'Plus feature plan incurs per-MAU fees; Essentials plan fits an admin-provisioned User Pool.',
    });

    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });

    if (!config.domain) {
      const domain = this.userPool.addDomain('ManagedLoginDomain', {
        cognitoDomain: { domainPrefix: `${config.prefix}-${this.account}` },
        managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
      });
      this.prefixDomain = `${domain.domainName}.auth.${this.region}.amazoncognito.com`;
      new CfnOutput(this, 'CognitoDomain', { value: this.prefixDomain });
    }
  }
}
