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

import { setAccountCookie } from 'better-auth/cookies';
import { isEmailAllowed } from '#lib/server/allowlist.js';
import {
	buildAuthIpAddressHeaders,
	buildCognitoLogoutUrl,
	buildSocialProviders,
	getAuth,
	hasSignedInProvider
} from '#lib/server/auth.js';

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
		microsoftClientId: '',
		microsoftClientSecret: '',
		microsoftTenantId: '',
		microsoftAuthority: 'https://login.microsoftonline.com',
		microsoftConfigured: false,
		addressHeader: '',
		ipAddressHeaders: ['x-forwarded-for', 'x-client-ip'],
		authAccessMode: 'allowlist',
		allowedEmails: ['allowed@example.com'],
		allowedDomains: [],
		enableE2ePasswordAuth: false,
		e2eTestEmail: 'e2e@example.com',
		e2eTestPassword: '',
		enableMockScreens: false,
		appStage: '',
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

const VALID_MICROSOFT = {
	microsoftClientId: '11111111-2222-3333-4444-555555555555',
	microsoftClientSecret: 'microsoft-client-secret-789',
	microsoftTenantId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
	microsoftAuthority: 'https://login.microsoftonline.com',
	microsoftConfigured: true
};

describe('auth multi-provider configuration', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue(makeConfig());
	});

	it('builds socialProviders dynamically for none, Google, Cognito, Microsoft, and combinations', () => {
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

		const microsoftOnly = buildSocialProviders(makeConfig(VALID_MICROSOFT));
		expect(Object.keys(microsoftOnly ?? {})).toEqual(['microsoft']);
		expect(microsoftOnly?.microsoft).toMatchObject({
			clientId: VALID_MICROSOFT.microsoftClientId,
			clientSecret: VALID_MICROSOFT.microsoftClientSecret,
			tenantId: VALID_MICROSOFT.microsoftTenantId,
			authority: 'https://login.microsoftonline.com',
			prompt: 'select_account'
		});

		const microsoftCustomAuthority = buildSocialProviders(
			makeConfig({
				...VALID_MICROSOFT,
				microsoftAuthority: 'https://contoso.ciamlogin.com'
			})
		);
		expect(microsoftCustomAuthority?.microsoft).toMatchObject({
			authority: 'https://contoso.ciamlogin.com'
		});

		const both = buildSocialProviders(makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO }));
		expect(Object.keys(both ?? {}).sort()).toEqual(['cognito', 'google']);

		const allThree = buildSocialProviders(
			makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO, ...VALID_MICROSOFT })
		);
		expect(Object.keys(allThree ?? {}).sort()).toEqual(['cognito', 'google', 'microsoft']);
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

	it('maps Microsoft Entra ID emailVerified fail-closed and enforces allowlist compatibility', () => {
		const config = makeConfig({
			...VALID_MICROSOFT,
			authAccessMode: 'allowlist',
			allowedEmails: ['alice@contoso.com'],
			allowedDomains: ['verified.example.com']
		});
		const providers = buildSocialProviders(config);
		const microsoftProvider = providers?.microsoft;
		if (!microsoftProvider || typeof microsoftProvider === 'function') {
			throw new Error('Expected static Microsoft provider config');
		}

		const microsoftMap = microsoftProvider.mapProfileToUser;
		expect(microsoftMap).toBeDefined();

		const baseProfile = {
			oid: 'oid-1',
			sub: 'sub-1',
			tid: VALID_MICROSOFT.microsoftTenantId,
			preferred_username: 'alice@contoso.com',
			name: 'Alice Example'
		} as Parameters<NonNullable<typeof microsoftMap>>[0];

		// 1. Explicit email_verified=true passes allowlist
		const explicitVerified = microsoftMap?.({
			...baseProfile,
			email: 'alice@contoso.com',
			email_verified: true
		}) as { email?: string; emailVerified?: boolean; name?: string };
		expect(explicitVerified).toEqual({
			email: 'alice@contoso.com',
			emailVerified: true,
			name: 'Alice Example'
		});
		expect(
			isEmailAllowed(explicitVerified.email, explicitVerified.emailVerified === true, config)
		).toBe(true);

		// 2. Explicit email_verified=false is NEVER overridden by xms_edov or verified_primary_email
		const explicitFalse = microsoftMap?.({
			...baseProfile,
			email: 'alice@contoso.com',
			email_verified: false,
			xms_edov: true,
			verified_primary_email: ['alice@contoso.com']
		}) as { email?: string; emailVerified?: boolean };
		expect(explicitFalse.emailVerified).toBe(false);
		expect(isEmailAllowed(explicitFalse.email, explicitFalse.emailVerified === true, config)).toBe(
			false
		);

		// 3. verified_primary_email / verified_secondary_email match case-insensitively when email_verified is omitted
		const verifiedPrimary = microsoftMap?.({
			...baseProfile,
			email: 'ALICE@Contoso.com',
			verified_primary_email: ['alice@contoso.com'],
			name: ''
		}) as { email?: string; emailVerified?: boolean; name?: string };
		expect(verifiedPrimary).toEqual({
			email: 'ALICE@Contoso.com',
			emailVerified: true,
			name: 'alice@contoso.com'
		});
		expect(
			isEmailAllowed(verifiedPrimary.email, verifiedPrimary.emailVerified === true, config)
		).toBe(true);

		const verifiedSecondary = microsoftMap?.({
			...baseProfile,
			email: 'bob@verified.example.com',
			verified_secondary_email: ['BOB@VERIFIED.EXAMPLE.COM']
		}) as { email?: string; emailVerified?: boolean };
		expect(verifiedSecondary.emailVerified).toBe(true);
		expect(
			isEmailAllowed(verifiedSecondary.email, verifiedSecondary.emailVerified === true, config)
		).toBe(true);

		// 4. xms_edov=true (or 1 / 'true') confirms email domain verification when email_verified is omitted
		const edovVerified = microsoftMap?.({
			...baseProfile,
			email: 'alice@contoso.com',
			xms_edov: true
		}) as { email?: string; emailVerified?: boolean };
		expect(edovVerified.emailVerified).toBe(true);
		expect(isEmailAllowed(edovVerified.email, edovVerified.emailVerified === true, config)).toBe(
			true
		);

		// 5. Missing verification claims fail closed (even for allowlisted email)
		const unverified = microsoftMap?.({
			...baseProfile,
			email: 'alice@contoso.com'
		}) as { email?: string; emailVerified?: boolean };
		expect(unverified.emailVerified).toBe(false);
		expect(isEmailAllowed(unverified.email, unverified.emailVerified === true, config)).toBe(false);

		// 6. Verified email outside allowlist is rejected
		const disallowed = microsoftMap?.({
			...baseProfile,
			email: 'intruder@evil.example',
			email_verified: true
		}) as { email?: string; emailVerified?: boolean };
		expect(disallowed.emailVerified).toBe(true);
		expect(isEmailAllowed(disallowed.email, disallowed.emailVerified === true, config)).toBe(false);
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

	it('creates a Better Auth instance that initiates Cognito, Google, and Microsoft OAuth flows', async () => {
		getServerConfigMock.mockReturnValue(
			makeConfig({
				...VALID_GOOGLE,
				...VALID_COGNITO,
				...VALID_MICROSOFT,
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

		const microsoftSignIn = await auth.api.signInSocial({
			body: {
				provider: 'microsoft',
				callbackURL: '/'
			}
		});
		expect(microsoftSignIn.url).toBeDefined();
		const microsoftUrl = new URL(microsoftSignIn.url as string);
		expect(microsoftUrl.origin).toBe('https://login.microsoftonline.com');
		expect(microsoftUrl.pathname).toBe(
			`/${VALID_MICROSOFT.microsoftTenantId}/oauth2/v2.0/authorize`
		);
		expect(microsoftUrl.searchParams.get('client_id')).toBe(VALID_MICROSOFT.microsoftClientId);
		expect(microsoftUrl.searchParams.get('prompt')).toBe('select_account');
		expect(microsoftUrl.searchParams.get('redirect_uri')).toBe(
			'https://d111111abcdef8.cloudfront.net/api/auth/callback/microsoft'
		);

		// Updating MICROSOFT_AUTHORITY invalidates the cached auth instance via modeKey
		getServerConfigMock.mockReturnValue(
			makeConfig({
				...VALID_MICROSOFT,
				microsoftAuthority: 'https://contoso.ciamlogin.com'
			})
		);
		const customAuth = await getAuth();
		const customMicrosoftSignIn = await customAuth.api.signInSocial({
			body: {
				provider: 'microsoft',
				callbackURL: '/'
			}
		});
		expect(customMicrosoftSignIn.url).toBeDefined();
		const customMicrosoftUrl = new URL(customMicrosoftSignIn.url as string);
		expect(customMicrosoftUrl.origin).toBe('https://contoso.ciamlogin.com');
		expect(customMicrosoftUrl.pathname).toBe(
			`/${VALID_MICROSOFT.microsoftTenantId}/oauth2/v2.0/authorize`
		);
	});

	it('builds Cognito Managed Login logout URLs strictly from server config', () => {
		expect(buildCognitoLogoutUrl(makeConfig())).toBeNull();
		expect(
			buildCognitoLogoutUrl(
				makeConfig({
					...VALID_COGNITO,
					cognitoConfigured: false
				})
			)
		).toBeNull();

		const url = buildCognitoLogoutUrl(
			makeConfig({
				...VALID_COGNITO,
				appUrl: 'https://app.example.com'
			})
		);
		expect(url).toBe(
			'https://my-app.auth.ap-northeast-1.amazoncognito.com/logout?client_id=cognito-client-id-123&logout_uri=https%3A%2F%2Fapp.example.com%2Flogin'
		);
	});

	it('detects signed-in provider from Better Auth stateless account_data JWE cookie', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		const auth = await getAuth();
		const ctx = await auth.$context;

		const mintCookieHeader = async (account: {
			id: string;
			accountId: string;
			providerId: string;
			userId: string;
			createdAt: Date;
			updatedAt: Date;
		}): Promise<string> => {
			const emitted: string[] = [];
			await setAccountCookie(
				{
					context: ctx,
					headers: new Headers(),
					getCookie: () => null,
					setCookie: (name: string, value: string) => {
						emitted.push(`${name}=${value}`);
					}
				} as unknown as Parameters<typeof setAccountCookie>[0],
				account
			);
			return emitted.join('; ');
		};

		const now = new Date();
		const cognitoCookie = await mintCookieHeader({
			id: 'acc-1',
			accountId: 'sub-1',
			providerId: 'cognito',
			userId: 'user-1',
			createdAt: now,
			updatedAt: now
		});
		const googleCookie = await mintCookieHeader({
			id: 'acc-2',
			accountId: 'g-1',
			providerId: 'google',
			userId: 'user-2',
			createdAt: now,
			updatedAt: now
		});

		expect(
			await hasSignedInProvider(auth, new Headers({ cookie: cognitoCookie }), 'cognito', 'user-1')
		).toBe(true);
		expect(
			await hasSignedInProvider(
				auth,
				new Headers({ cookie: cognitoCookie }),
				'cognito',
				'different-user'
			)
		).toBe(false);
		expect(
			await hasSignedInProvider(auth, new Headers({ cookie: googleCookie }), 'cognito', 'user-2')
		).toBe(false);
		expect(await hasSignedInProvider(auth, new Headers(), 'cognito')).toBe(false);
	});
});
