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
import type { LightEnvConfig } from './config.ts';
import { acknowledge } from './nag.ts';

export interface LightAuthStackProps extends StackProps {
  readonly config: LightEnvConfig;
}

/**
 * Amazon Cognito User Pool (Essentials plan, admin-only provisioning, MFA required: TOTP + Passkey)
 * and Managed Login v2 prefix domain when no custom domain is configured.
 *
 * Kept in its own stack so replacing WebStack never deletes existing user accounts.
 */
export class LightAuthStack extends Stack {
  readonly userPool: UserPool;
  /** Cognito Managed Login prefix domain host (`<prefix>-<account>.auth.<region>.amazoncognito.com`) when `domain` is unset. */
  readonly prefixDomain?: string;

  constructor(scope: Construct, id: string, props: LightAuthStackProps) {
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
      // MFA is strictly required: TOTP only (no SMS cost or IAM role) alongside Passkeys.
      mfa: Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      signInPolicy: {
        allowedFirstAuthFactors: {
          password: true,
          passkey: true,
        },
      },
      passkeyUserVerification: PasskeyUserVerification.REQUIRED,
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      deletionProtection: config.removalPolicy === RemovalPolicy.RETAIN,
      removalPolicy: config.removalPolicy,
    });

    // Enable Passkey with user verification to satisfy MFA directly in an MFA-required pool.
    (this.userPool.node.defaultChild as CfnUserPool).webAuthnFactorConfiguration =
      'MULTI_FACTOR_WITH_USER_VERIFICATION';

    acknowledge(this.userPool, {
      id: 'AwsSolutions-COG8',
      reason:
        'Cognito Essentials plan includes 10,000 free MAUs for this <$10/month Light architecture; Plus tier incurs per-MAU fees.',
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
