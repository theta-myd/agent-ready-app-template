import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedServerConfig } from '#lib/server/env.js';

const { getServerConfigMock, createAuthSessionStoreMock } = vi.hoisted(() => ({
	getServerConfigMock: vi.fn<() => ResolvedServerConfig>(),
	createAuthSessionStoreMock: vi.fn(async () => ({
		cookieCacheEnabled: true
	}))
}));

vi.mock('#lib/server/env.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/env.js')>();
	return {
		...actual,
		getServerConfig: getServerConfigMock
	};
});

vi.mock('#lib/server/backend.js', () => ({
	createAuthSessionStore: createAuthSessionStoreMock
}));

import { buildAuthIpAddressHeaders, buildSocialProviders, getAuth } from '#lib/server/auth.js';

function makeConfig(overrides: Partial<ResolvedServerConfig> = {}): ResolvedServerConfig {
	return {
		architectureVariant: 'light',
		appUrl: 'https://d111111abcdef8.cloudfront.net',
		betterAuthUrl: 'https://d111111abcdef8.cloudfront.net',
		betterAuthSecret: 'unit-test-only-secret-000000000000',
		betterAuthSecretConfigured: true,
		googleClientId: '',
		googleClientSecret: '',
		googleOAuthConfigured: false,
		cognitoClientId: '',
		cognitoClientSecret: '',
		cognitoDomain: '',
		cognitoRegion: '',
		cognitoUserPoolId: '',
		cognitoConfigured: false,
		addressHeader: '',
		ipAddressHeaders: ['x-forwarded-for', 'x-client-ip'],
		authAccessMode: 'allowlist',
		allowedEmails: ['allowed@example.com'],
		allowedDomains: [],
		enableE2ePasswordAuth: false,
		e2eTestEmail: 'e2e@example.com',
		e2eTestPassword: '',
		googleCloudProject: '',
		firestoreEmulatorHost: '',
		authDatabaseUrl: '',
		authDatabaseConfigured: false,
		apiBaseUrl: '',
		apiConfigured: false,
		apiAudience: '',
		internalApiJwtSecret: 'unit-test-only-internal-jwt-secret-32b',
		internalApiJwtSecretConfigured: true,
		...overrides
	};
}

const VALID_GOOGLE = {
	googleClientId: 'google-client-id.apps.googleusercontent.com',
	googleClientSecret: 'google-client-secret',
	googleOAuthConfigured: true
};

const VALID_COGNITO = {
	cognitoClientId: 'cognito-client-id-123',
	cognitoClientSecret: 'cognito-client-secret-456',
	cognitoDomain: 'my-app.auth.ap-northeast-1.amazoncognito.com',
	cognitoRegion: 'ap-northeast-1',
	cognitoUserPoolId: 'ap-northeast-1_PoolId123',
	cognitoConfigured: true
};

describe('auth multi-provider configuration', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue(makeConfig());
	});

	it('builds socialProviders dynamically for none, Google, Cognito, and both', () => {
		expect(buildSocialProviders(makeConfig())).toBeUndefined();

		const googleOnly = buildSocialProviders(makeConfig(VALID_GOOGLE));
		expect(Object.keys(googleOnly ?? {})).toEqual(['google']);

		const cognitoOnly = buildSocialProviders(makeConfig(VALID_COGNITO));
		expect(Object.keys(cognitoOnly ?? {})).toEqual(['cognito']);
		expect(cognitoOnly?.cognito).toMatchObject({
			clientId: VALID_COGNITO.cognitoClientId,
			clientSecret: VALID_COGNITO.cognitoClientSecret,
			domain: VALID_COGNITO.cognitoDomain,
			region: VALID_COGNITO.cognitoRegion,
			userPoolId: VALID_COGNITO.cognitoUserPoolId,
			requireClientSecret: true
		});

		const both = buildSocialProviders(makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO }));
		expect(Object.keys(both ?? {}).sort()).toEqual(['cognito', 'google']);
	});

	it('normalizes Cognito and Google emailVerified strictly to boolean via mapProfileToUser', () => {
		const providers = buildSocialProviders(makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO }));
		const cognitoProvider = providers?.cognito;
		const googleProvider = providers?.google;

		if (!cognitoProvider || typeof cognitoProvider === 'function') {
			throw new Error('Expected static Cognito provider config');
		}
		if (!googleProvider || typeof googleProvider === 'function') {
			throw new Error('Expected static Google provider config');
		}

		const cognitoMap = cognitoProvider.mapProfileToUser;
		expect(cognitoMap).toBeDefined();
		expect(
			cognitoMap?.({
				sub: 'sub-1',
				email: 'user@example.com',
				email_verified: true,
				name: '',
				given_name: '',
				username: '',
				aud: 'aud',
				iss: 'iss',
				exp: 0,
				iat: 0
			})
		).toEqual({
			emailVerified: true,
			name: 'user@example.com'
		});
		expect(
			cognitoMap?.({
				sub: 'sub-2',
				email: 'unverified@example.com',
				email_verified: undefined as unknown as boolean,
				name: 'Cognito User',
				aud: 'aud',
				iss: 'iss',
				exp: 0,
				iat: 0
			})
		).toEqual({
			emailVerified: false,
			name: 'Cognito User'
		});

		const googleMap = googleProvider.mapProfileToUser;
		expect(
			googleMap?.({
				sub: 'g-1',
				email: 'user@example.com',
				email_verified: false,
				name: 'Google User',
				given_name: 'Google',
				family_name: 'User',
				picture: '',
				aud: 'aud',
				azp: 'azp',
				iss: 'iss',
				exp: 0,
				iat: 0
			})
		).toEqual({
			emailVerified: false
		});
	});

	it('resolves CloudFront x-client-ip header priority for Better Auth IP tracking', () => {
		expect(
			buildAuthIpAddressHeaders(
				makeConfig({
					addressHeader: 'x-client-ip',
					ipAddressHeaders: ['x-client-ip', 'x-forwarded-for']
				})
			)
		).toEqual(['x-client-ip', 'x-forwarded-for']);

		expect(buildAuthIpAddressHeaders(makeConfig({ ipAddressHeaders: [] }))).toEqual([
			'x-forwarded-for',
			'x-client-ip'
		]);
	});

	it('creates a Better Auth instance that initiates both Cognito and Google OAuth flows', async () => {
		getServerConfigMock.mockReturnValue(
			makeConfig({
				...VALID_GOOGLE,
				...VALID_COGNITO,
				addressHeader: 'x-client-ip',
				ipAddressHeaders: ['x-client-ip', 'x-forwarded-for']
			})
		);

		const auth = await getAuth();
		expect(auth.options.advanced?.ipAddress?.ipAddressHeaders).toEqual([
			'x-client-ip',
			'x-forwarded-for'
		]);

		const cognitoSignIn = await auth.api.signInSocial({
			body: {
				provider: 'cognito',
				callbackURL: '/'
			}
		});
		expect(cognitoSignIn.url).toBeDefined();
		const cognitoUrl = new URL(cognitoSignIn.url as string);
		expect(cognitoUrl.origin).toBe('https://my-app.auth.ap-northeast-1.amazoncognito.com');
		expect(cognitoUrl.pathname).toBe('/oauth2/authorize');
		expect(cognitoUrl.searchParams.get('client_id')).toBe(VALID_COGNITO.cognitoClientId);
		expect(cognitoUrl.searchParams.get('redirect_uri')).toBe(
			'https://d111111abcdef8.cloudfront.net/api/auth/callback/cognito'
		);

		const googleSignIn = await auth.api.signInSocial({
			body: {
				provider: 'google',
				callbackURL: '/'
			}
		});
		expect(googleSignIn.url).toBeDefined();
		const googleUrl = new URL(googleSignIn.url as string);
		expect(googleUrl.origin).toBe('https://accounts.google.com');
		expect(googleUrl.searchParams.get('redirect_uri')).toBe(
			'https://d111111abcdef8.cloudfront.net/api/auth/callback/google'
		);
	});
});
