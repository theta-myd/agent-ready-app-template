import { Duration, type RemovalPolicy, SecretValue, Stack } from 'aws-cdk-lib';
import {
  CfnManagedLoginBranding,
  type CfnUserPoolClient,
  ClientAttributes,
  type IUserPool,
  OAuthScope,
  UserPoolClient,
  UserPoolClientIdentityProvider,
} from 'aws-cdk-lib/aws-cognito';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import { acknowledge } from '../nag.ts';

/** Better Auth Cognito OAuth callback path (`<origin>/api/auth/callback/cognito`). */
export const COGNITO_CALLBACK_PATH = '/api/auth/callback/cognito';

/**
 * Post-logout redirect path matching apps/web `/login`.
 * Must stay identical to `COGNITO_LOGOUT_RETURN_PATH` in `apps/web/src/lib/server/auth.ts`.
 */
export const COGNITO_LOGOUT_PATH = '/login';

/** Return path after Cognito Managed Login Passkey enrollment (`/passkeys/add`). */
export const COGNITO_PASSKEY_RETURN_PATH = '/account/passkey';

/** OAuth callback path for the on-demand passkey-management step-up flow. */
export const COGNITO_PASSKEY_CALLBACK_PATH = '/account/passkey/callback';

/** Feature-gate env var telling `apps/web` that this App Client permits the passkey scope & callbacks. */
export const COGNITO_PASSKEY_MANAGEMENT_ENABLED_ENV = 'COGNITO_PASSKEY_MANAGEMENT_ENABLED';

export interface CognitoAppClientProps {
  readonly prefix: string;
  readonly userPool: IUserPool;
  /** Managed Login host (`auth.<domain>` when custom domain is set, or AuthStack prefix domain). */
  readonly cognitoDomain: string;
  /** Canonical public application origin (`https://<domain>` or `https://<distribution>.cloudfront.net`). */
  readonly origin: string;
  readonly removalPolicy: RemovalPolicy;
}

export interface CognitoAppClientResult {
  /** Non-secret Cognito environment variables for apps/web. */
  readonly environment: Record<string, string>;
  /** Secrets Manager secret holding the generated Cognito App Client Secret. */
  readonly clientSecret: Secret;
}

/**
 * Provision a confidential Amazon Cognito App Client for apps/web (Better Auth BFF),
 * Managed Login v2 default branding, and a Secrets Manager secret populated via
 * CloudFormation `Fn::GetAtt ClientSecret` (zero custom-resource Lambdas, zero secrets in templates).
 */
export function cognitoAppClient(scope: Construct, props: CognitoAppClientProps): CognitoAppClientResult {
  const client = new UserPoolClient(scope, 'CognitoAppClient', {
    userPool: props.userPool,
    userPoolClientName: `${props.prefix}-app`,
    generateSecret: true,
    oAuth: {
      flows: { authorizationCodeGrant: true },
      scopes: [OAuthScope.OPENID, OAuthScope.PROFILE, OAuthScope.EMAIL, OAuthScope.COGNITO_ADMIN],
      callbackUrls: [
        `${props.origin}${COGNITO_CALLBACK_PATH}`,
        `${props.origin}${COGNITO_PASSKEY_RETURN_PATH}`,
        `${props.origin}${COGNITO_PASSKEY_CALLBACK_PATH}`,
      ],
      logoutUrls: [`${props.origin}${COGNITO_LOGOUT_PATH}`],
    },
    supportedIdentityProviders: [UserPoolClientIdentityProvider.COGNITO],
    preventUserExistenceErrors: true,
    enableTokenRevocation: true,
    accessTokenValidity: Duration.hours(1),
    idTokenValidity: Duration.hours(1),
    refreshTokenValidity: Duration.days(30),
    // Email is required by the User Pool; keep it writable for first-login password setup.
    writeAttributes: new ClientAttributes().withStandardAttributes({ email: true }),
  });

  // Restrict ExplicitAuthFlows strictly to choice-based sign-in (ALLOW_USER_AUTH for Passkey + Password
  // under Managed Login v2) and refresh tokens; disable legacy USER_SRP / USER_PASSWORD / ADMIN_USER_PASSWORD API flows.
  const cfnClient = client.node.defaultChild as CfnUserPoolClient;
  cfnClient.explicitAuthFlows = ['ALLOW_USER_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'];

  // Managed Login v2 requires a branding resource per App Client.
  // Set colorSchemeMode to DYNAMIC so Managed Login automatically adapts to the browser/OS
  // light & dark mode preference while inheriting Cognito's default light/dark palettes.
  new CfnManagedLoginBranding(scope, 'CognitoLoginBranding', {
    userPoolId: props.userPool.userPoolId,
    clientId: client.userPoolClientId,
    settings: {
      categories: {
        global: {
          colorSchemeMode: 'DYNAMIC',
        },
      },
    },
  });

  const clientSecret = new Secret(scope, 'CognitoClientSecret', {
    secretName: `${props.prefix}/cognito-client-secret`,
    description: 'Amazon Cognito App Client secret (COGNITO_CLIENT_SECRET)',
    secretStringValue: SecretValue.resourceAttribute(cfnClient.attrClientSecret),
    removalPolicy: props.removalPolicy,
  });
  acknowledge(clientSecret, {
    id: 'AwsSolutions-SMG4',
    reason: 'Cognito App Client secret is managed by Cognito; rotate by replacing the App Client.',
  });

  return {
    environment: {
      COGNITO_CLIENT_ID: client.userPoolClientId,
      COGNITO_DOMAIN: props.cognitoDomain,
      COGNITO_REGION: Stack.of(scope).region,
      COGNITO_USER_POOL_ID: props.userPool.userPoolId,
      [COGNITO_PASSKEY_MANAGEMENT_ENABLED_ENV]: 'true',
    },
    clientSecret,
  };
}
