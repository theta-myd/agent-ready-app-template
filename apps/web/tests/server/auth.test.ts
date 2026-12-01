import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedServerConfig } from '#lib/server/env.js';

const {
	getServerConfigMock,
	createAuthSessionStoreMock,
	runMigrationsMock,
	getMigrationsMock,
	sqliteDatabaseMock
} = vi.hoisted(() => {
	const runMigrationsMock = vi.fn(async () => {});
	return {
		// Stands in for `bun:sqlite`'s Database, which this runner may not have.
		sqliteDatabaseMock: vi.fn(),
		getServerConfigMock: vi.fn<() => ResolvedServerConfig>(),
		createAuthSessionStoreMock: vi.fn(
			async (): Promise<{
				database?: unknown;
				cookieCacheEnabled: boolean;
				close?: () => Promise<void>;
			}> => ({
				cookieCacheEnabled: true
			})
		),
		runMigrationsMock,
		getMigrationsMock: vi.fn(async () => ({
			runMigrations: runMigrationsMock
		}))
	};
});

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

vi.mock('better-auth/db/migration', () => ({
	getMigrations: getMigrationsMock
}));

vi.mock('bun:sqlite', () => ({
	Database: sqliteDatabaseMock
}));

import { memoryAdapter } from 'better-auth/adapters/memory';
import { getAccountCookie, setAccountCookie } from 'better-auth/cookies';
import { isEmailAllowed } from '#lib/server/allowlist.js';
import {
	ACCOUNT_OPTIONS,
	AUTH_DATABASE_HOOKS,
	buildAuthIpAddressHeaders,
	buildCognitoLogoutUrl,
	buildDisabledAuthPaths,
	buildSharedAuthOptions,
	buildSocialProviders,
	getAuth,
	hasSignedInProvider,
	resolveSignedInCognitoSubject,
	shouldUseStandardE2eSessionStore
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
		cognitoPasskeyManagementEnabled: false,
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

const APP_ORIGIN = 'https://d111111abcdef8.cloudfront.net';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const COGNITO_TOKEN_ENDPOINT = `https://${VALID_COGNITO.cognitoDomain}/oauth2/token`;

type SocialProviderId = 'google' | 'cognito' | 'microsoft';
type AuthInstance = Awaited<ReturnType<typeof getAuth>>;

function base64Url(value: unknown): string {
	return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** An unsigned ID token: the callback reads the claims of the token it got from the token endpoint. */
function fakeIdToken(claims: Record<string, unknown>): string {
	return `${base64Url({ alg: 'RS256', typ: 'JWT' })}.${base64Url(claims)}.signature`;
}

/** Answers the providers' token endpoints with the given ID-token claims. No request leaves the test. */
function stubTokenEndpoints(claimsByEndpoint: Record<string, Record<string, unknown>>): void {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL | Request) => {
			const url = input instanceof Request ? input.url : String(input);
			const claims = claimsByEndpoint[url];
			if (!claims) {
				throw new Error(`Unexpected outbound request in a unit test: ${url}`);
			}
			return Response.json({
				access_token: 'unit-test-access-token',
				token_type: 'Bearer',
				expires_in: 3600,
				id_token: fakeIdToken(claims)
			});
		})
	);
}

function cookieHeader(response: Response): string {
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.join('; ');
}

/**
 * Runs the redirect flow the login page starts (`signIn.social` with `errorCallbackURL: '/login'`)
 * through the Better Auth handler and returns the callback response.
 */
async function signInThroughCallback(
	auth: AuthInstance,
	provider: SocialProviderId
): Promise<Response> {
	const start = await auth.handler(
		new Request(`${APP_ORIGIN}/api/auth/sign-in/social`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
			body: JSON.stringify({ provider, callbackURL: '/', errorCallbackURL: '/login' })
		})
	);
	expect(start.status).toBe(200);
	const { url } = (await start.json()) as { url: string };
	const state = new URL(url).searchParams.get('state');
	expect(state).toBeTruthy();

	return auth.handler(
		new Request(
			`${APP_ORIGIN}/api/auth/callback/${provider}?code=unit-test-code&state=${encodeURIComponent(state ?? '')}`,
			{ headers: { cookie: cookieHeader(start) } }
		)
	);
}

function hasSessionCookie(response: Response): boolean {
	return response.headers.getSetCookie().some((cookie) => /session_token=[^;]/.test(cookie));
}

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
		expect(ctx.options.account?.storeAccountCookie).toBe(true);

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

		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const failingAuth = {
				$context: Promise.reject(new Error('context boom')),
				api: {
					listUserAccounts: vi.fn(async () => {
						throw new Error('db boom');
					})
				}
			} as unknown as Parameters<typeof hasSignedInProvider>[0];

			expect(
				await hasSignedInProvider(
					failingAuth,
					new Headers({ cookie: 'better-auth.account_data=super-secret-cookie' }),
					'cognito',
					'user-1'
				)
			).toBe(false);
			expect(warnSpy).toHaveBeenCalledTimes(2);
			for (const call of warnSpy.mock.calls) {
				expect(call.join(' ')).not.toContain('super-secret-cookie');
			}
		} finally {
			warnSpy.mockRestore();
		}
	});

	it('resolveSignedInCognitoSubject fails closed across stateless and database modes', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		const auth = await getAuth();
		const ctx = await auth.$context;

		const mintCookieHeader = async (account: {
			id: string;
			accountId: string;
			providerId: string;
			userId?: string;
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
				account as Parameters<typeof setAccountCookie>[1]
			);
			return emitted.join('; ');
		};

		const now = new Date();
		const validCookie = await mintCookieHeader({
			id: 'acc-1',
			accountId: 'cognito-sub-1',
			providerId: 'cognito',
			userId: 'user-1',
			createdAt: now,
			updatedAt: now
		});
		const missingUserIdCookie = await mintCookieHeader({
			id: 'acc-2',
			accountId: 'cognito-sub-2',
			providerId: 'cognito',
			userId: '',
			createdAt: now,
			updatedAt: now
		});
		const emptyAccountIdCookie = await mintCookieHeader({
			id: 'acc-3',
			accountId: '   ',
			providerId: 'cognito',
			userId: 'user-1',
			createdAt: now,
			updatedAt: now
		});
		const googleCookie = await mintCookieHeader({
			id: 'acc-4',
			accountId: 'google-sub-1',
			providerId: 'google',
			userId: 'user-1',
			createdAt: now,
			updatedAt: now
		});

		// Stateless: exact provider + userId + non-empty accountId required
		expect(
			await resolveSignedInCognitoSubject(auth, new Headers({ cookie: validCookie }), 'user-1')
		).toBe('cognito-sub-1');
		expect(
			await resolveSignedInCognitoSubject(auth, new Headers({ cookie: validCookie }), 'other-user')
		).toBeNull();
		expect(
			await resolveSignedInCognitoSubject(auth, new Headers({ cookie: validCookie }), '')
		).toBeNull();
		expect(
			await resolveSignedInCognitoSubject(
				auth,
				new Headers({ cookie: missingUserIdCookie }),
				'user-1'
			)
		).toBeNull();
		expect(
			await resolveSignedInCognitoSubject(
				auth,
				new Headers({ cookie: emptyAccountIdCookie }),
				'user-1'
			)
		).toBeNull();
		expect(
			await resolveSignedInCognitoSubject(auth, new Headers({ cookie: googleCookie }), 'user-1')
		).toBeNull();
		expect(await resolveSignedInCognitoSubject(auth, new Headers(), 'user-1')).toBeNull();

		// Stateless context error fails closed without falling back to listUserAccounts
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const listUserAccounts = vi.fn(async () => [
				{ providerId: 'cognito', userId: 'user-1', accountId: 'should-not-use' }
			]);
			const failingStatelessAuth = {
				$context: Promise.reject(new Error('context boom')),
				api: { listUserAccounts }
			} as unknown as Parameters<typeof resolveSignedInCognitoSubject>[0];

			expect(
				await resolveSignedInCognitoSubject(failingStatelessAuth, new Headers(), 'user-1')
			).toBeNull();
			expect(listUserAccounts).not.toHaveBeenCalled();
		} finally {
			warnSpy.mockRestore();
		}

		// Database mode: requires exactly one cognito account for exact userId
		const dbAuth = (accounts: unknown[]) =>
			({
				api: { listUserAccounts: vi.fn(async () => accounts) }
			}) as unknown as Parameters<typeof resolveSignedInCognitoSubject>[0];

		expect(
			await resolveSignedInCognitoSubject(
				dbAuth([
					{ providerId: 'google', userId: 'user-1', accountId: 'g-1' },
					{ providerId: 'cognito', userId: 'user-1', accountId: 'sub-db-1' }
				]),
				new Headers(),
				'user-1'
			)
		).toBe('sub-db-1');

		// Multiple cognito accounts -> fail closed
		expect(
			await resolveSignedInCognitoSubject(
				dbAuth([
					{ providerId: 'cognito', userId: 'user-1', accountId: 'sub-a' },
					{ providerId: 'cognito', userId: 'user-1', accountId: 'sub-b' }
				]),
				new Headers(),
				'user-1'
			)
		).toBeNull();

		// Wrong userId or empty accountId -> fail closed
		expect(
			await resolveSignedInCognitoSubject(
				dbAuth([{ providerId: 'cognito', userId: 'user-2', accountId: 'sub-other' }]),
				new Headers(),
				'user-1'
			)
		).toBeNull();
		expect(
			await resolveSignedInCognitoSubject(
				dbAuth([{ providerId: 'cognito', userId: 'user-1', accountId: '  ' }]),
				new Headers(),
				'user-1'
			)
		).toBeNull();
	});
});

describe('stateless account cookie', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('keeps provider tokens out of the account_data cookie on a first and a repeated sign-in', async () => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		const claims = {
			sub: 'cognito-sub-cookie',
			email: 'cookie@example.com',
			email_verified: true,
			name: 'Bo'
		};
		// Token lengths in the range a real provider returns, including a refresh token.
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: 'a'.repeat(1100),
					refresh_token: 'r'.repeat(1800),
					token_type: 'Bearer',
					expires_in: 3600,
					id_token: fakeIdToken(claims)
				})
			)
		);
		const auth = await getAuth();
		const ctx = await auth.$context;
		expect(ctx.options.account?.storeAccountCookie).toBe(true);

		// The repeated sign-in takes Better Auth's "account already linked" path, which builds the
		// cookie from the fresh tokens before any database hook runs.
		for (const round of ['first', 'repeated']) {
			const response = await signInThroughCallback(auth, 'cognito');
			expect(response.headers.get('location'), round).toBe('/');

			const pairs = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
			const jar = new Map(
				pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])
			);
			const account = await getAccountCookie({
				context: ctx,
				headers: new Headers({ cookie: pairs.join('; ') }),
				getCookie: (name: string) => jar.get(name) ?? null
			} as unknown as Parameters<typeof getAccountCookie>[0]);

			expect(account?.providerId, round).toBe('cognito');
			expect(account?.accessToken ?? null, round).toBeNull();
			expect(account?.refreshToken ?? null, round).toBeNull();
			expect(account?.idToken ?? null, round).toBeNull();
			// A single cookie, not a chunked series: the request headers stay small.
			expect(
				pairs.filter((pair) => pair.includes('account_data')),
				round
			).toHaveLength(1);
		}
	});
});

describe('auth account linking and ID-token sign-in defaults', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue(
			makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO, ...VALID_MICROSOFT })
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('disables implicit account linking and encrypts OAuth tokens in the Better Auth options', async () => {
		expect(ACCOUNT_OPTIONS).toEqual({
			encryptOAuthTokens: true,
			accountLinking: { disableImplicitLinking: true }
		});

		const auth = await getAuth();
		expect(auth.options.account?.encryptOAuthTokens).toBe(true);
		expect(auth.options.account?.accountLinking?.disableImplicitLinking).toBe(true);
	});

	it('builds the production and the E2E configuration from the same shared options', () => {
		// createAuth spreads these options into both instances, so the E2E server (bun:sqlite, which
		// this runner may not have) carries the same account and provider defaults as production.
		for (const enableE2ePasswordAuth of [false, true]) {
			const config = makeConfig({
				...VALID_GOOGLE,
				...VALID_COGNITO,
				...VALID_MICROSOFT,
				enableE2ePasswordAuth
			});
			const shared = buildSharedAuthOptions(config);
			expect(shared.account).toBe(ACCOUNT_OPTIONS);
			expect(shared.databaseHooks).toBe(AUTH_DATABASE_HOOKS);
			expect(shared.disabledPaths).toEqual(buildDisabledAuthPaths(config));
			expect(shared.socialProviders?.google).toMatchObject({ disableIdTokenSignIn: true });
			expect(shared.socialProviders?.cognito).toMatchObject({ disableIdTokenSignIn: true });
			expect(shared.socialProviders?.microsoft).toMatchObject({ disableIdTokenSignIn: true });
			expect(shared.baseURL).toBe(APP_ORIGIN);
			expect(shared.advanced.useSecureCookies).toBe(true);
		}
	});

	it('disables ID-token sign-in on every social provider', async () => {
		const providers = buildSocialProviders(
			makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO, ...VALID_MICROSOFT })
		);
		expect(providers?.google).toMatchObject({ disableIdTokenSignIn: true });
		expect(providers?.cognito).toMatchObject({ disableIdTokenSignIn: true });
		expect(providers?.microsoft).toMatchObject({ disableIdTokenSignIn: true });

		// The endpoint refuses a client-submitted ID token before it looks at the token
		// (the stub fails the test if a verification request were sent).
		stubTokenEndpoints({});
		const auth = await getAuth();
		for (const provider of ['google', 'cognito', 'microsoft'] as const) {
			await expect(
				auth.api.signInSocial({
					body: { provider, idToken: { token: fakeIdToken({ sub: 'any' }) } }
				})
			).rejects.toMatchObject({
				status: 'NOT_FOUND',
				body: { code: 'ID_TOKEN_NOT_SUPPORTED' }
			});
		}
	});

	it('refuses a client-submitted ID token on the link endpoint as well', async () => {
		const email = 'link-id-token@example.com';
		stubTokenEndpoints({
			[COGNITO_TOKEN_ENDPOINT]: { sub: 'cognito-sub-4', email, email_verified: true, name: 'Di' }
		});
		const auth = await getAuth();
		const signedIn = await signInThroughCallback(auth, 'cognito');
		expect(hasSessionCookie(signedIn)).toBe(true);
		const signedInCookie = cookieHeader(signedIn);

		for (const provider of ['google', 'cognito', 'microsoft'] as const) {
			// Over HTTP, `/api/auth/link-social` is disabled completely (404).
			const httpResponse = await auth.handler(
				new Request(`${APP_ORIGIN}/api/auth/link-social`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						origin: APP_ORIGIN,
						cookie: signedInCookie
					},
					body: JSON.stringify({
						provider,
						callbackURL: '/',
						idToken: { token: fakeIdToken({ sub: 'any', email, email_verified: true }) }
					})
				})
			);
			expect(httpResponse.status).toBe(404);

			// Defense-in-depth: even if a project re-enables `/link-social`, `disableIdTokenSignIn`
			// still refuses client-submitted ID tokens.
			await expect(
				auth.api.linkSocialAccount({
					headers: new Headers({ cookie: signedInCookie }),
					body: {
						provider,
						callbackURL: '/',
						idToken: { token: fakeIdToken({ sub: 'any', email, email_verified: true }) }
					}
				})
			).rejects.toMatchObject({
				status: 'NOT_FOUND',
				body: { code: 'ID_TOKEN_NOT_SUPPORTED' }
			});
		}

		const { internalAdapter } = await auth.$context;
		const stored = await internalAdapter.findUserByEmail(email, { includeAccounts: true });
		expect(stored?.accounts.map((account) => account.providerId)).toEqual(['cognito']);
	});

	it('refuses a second provider with the same verified email instead of linking it', async () => {
		const email = 'linking@example.com';
		stubTokenEndpoints({
			[COGNITO_TOKEN_ENDPOINT]: { sub: 'cognito-sub-1', email, email_verified: true, name: 'Ada' },
			[GOOGLE_TOKEN_ENDPOINT]: { sub: 'google-sub-1', email, email_verified: true, name: 'Ada' }
		});
		const auth = await getAuth();

		// First sign-in creates the user with a Cognito account.
		const first = await signInThroughCallback(auth, 'cognito');
		expect(first.status).toBe(302);
		expect(first.headers.get('location')).toBe('/');
		expect(hasSessionCookie(first)).toBe(true);

		// The same verified email from Google is refused and sent back to the login page.
		const second = await signInThroughCallback(auth, 'google');
		expect(second.status).toBe(302);
		expect(second.headers.get('location')).toBe('/login?error=account_not_linked');
		expect(hasSessionCookie(second)).toBe(false);

		const { internalAdapter } = await auth.$context;
		const stored = await internalAdapter.findUserByEmail(email, { includeAccounts: true });
		expect(stored?.accounts.map((account) => account.providerId)).toEqual(['cognito']);

		// The first provider keeps working.
		const again = await signInThroughCallback(auth, 'cognito');
		expect(again.headers.get('location')).toBe('/');
		expect(hasSessionCookie(again)).toBe(true);
	});

	it('still signs in with a provider account that is already linked to the user', async () => {
		const email = 'already-linked@example.com';
		stubTokenEndpoints({
			[COGNITO_TOKEN_ENDPOINT]: { sub: 'cognito-sub-2', email, email_verified: true, name: 'Bo' },
			[GOOGLE_TOKEN_ENDPOINT]: { sub: 'google-sub-2', email, email_verified: true, name: 'Bo' }
		});
		const auth = await getAuth();

		const first = await signInThroughCallback(auth, 'cognito');
		expect(first.headers.get('location')).toBe('/');

		// A link that exists in the database (made before this default, or by an explicit link).
		const { internalAdapter } = await auth.$context;
		const stored = await internalAdapter.findUserByEmail(email);
		if (!stored) {
			throw new Error('Expected the first sign-in to create the user');
		}
		await internalAdapter.linkAccount({
			providerId: 'google',
			accountId: 'google-sub-2',
			userId: stored.user.id
		});

		const second = await signInThroughCallback(auth, 'google');
		expect(second.status).toBe(302);
		expect(second.headers.get('location')).toBe('/');
		expect(hasSessionCookie(second)).toBe(true);
	});

	it('refuses the same provider when its account ID for the email has changed', async () => {
		const email = 'subject-changed@example.com';
		stubTokenEndpoints({
			[COGNITO_TOKEN_ENDPOINT]: { sub: 'cognito-sub-old', email, email_verified: true, name: 'Cy' }
		});
		const auth = await getAuth();
		const first = await signInThroughCallback(auth, 'cognito');
		expect(first.headers.get('location')).toBe('/');

		// The provider now reports another subject for the same email (for example the user was
		// re-created at the provider). It is a provider account that is not linked to the user.
		stubTokenEndpoints({
			[COGNITO_TOKEN_ENDPOINT]: { sub: 'cognito-sub-new', email, email_verified: true, name: 'Cy' }
		});
		const refused = await signInThroughCallback(auth, 'cognito');
		expect(refused.status).toBe(302);
		expect(refused.headers.get('location')).toBe('/login?error=account_not_linked');
		expect(hasSessionCookie(refused)).toBe(false);

		const { internalAdapter } = await auth.$context;
		const stored = await internalAdapter.findUserByEmail(email, { includeAccounts: true });
		expect(stored?.accounts.map((account) => account.accountId)).toEqual(['cognito-sub-old']);

		// The repair documented in the README: point the stored account at the new provider account ID.
		const staleAccount = stored?.accounts[0];
		if (!stored || !staleAccount) {
			throw new Error('Expected the first sign-in to create the user and its account');
		}
		await internalAdapter.updateAccount(staleAccount.id, { accountId: 'cognito-sub-new' });
		const repaired = await signInThroughCallback(auth, 'cognito');
		expect(repaired.headers.get('location')).toBe('/');
		expect(hasSessionCookie(repaired)).toBe(true);
		const after = await internalAdapter.findUserByEmail(email, { includeAccounts: true });
		expect(after?.user.id).toBe(stored.user.id);
		expect(after?.accounts).toHaveLength(1);
	});
});

describe('Standard E2E session store selection', () => {
	const AUTH_DB_URL = 'postgres://auth_user:pw@127.0.0.1:5432/app';
	/** What a Standard project's `.env` (or a dev Standard deployment) has with E2E password auth on. */
	const STANDARD_E2E_WITHOUT_OPT_IN = {
		architectureVariant: 'standard',
		enableE2ePasswordAuth: true,
		authDatabaseConfigured: true,
		authDatabaseUrl: AUTH_DB_URL,
		e2eTestEmail: 'e2e@example.com',
		e2eTestPassword: 'e2e-password-1234'
	} satisfies Partial<ResolvedServerConfig>;

	beforeEach(() => {
		vi.clearAllMocks();
		createAuthSessionStoreMock.mockResolvedValue({ cookieCacheEnabled: true });
		runMigrationsMock.mockResolvedValue(undefined);
		sqliteDatabaseMock.mockImplementation(function inMemorySqlite() {
			return memoryAdapter({ user: [], session: [], account: [], verification: [] });
		});
	});

	it('uses the Standard session store only with E2E_AUTH_STORE=postgres, E2E auth, Standard variant, and AUTH_DATABASE_URL', () => {
		expect(
			shouldUseStandardE2eSessionStore(
				makeConfig({
					architectureVariant: 'standard',
					enableE2ePasswordAuth: true,
					e2eAuthStore: 'postgres',
					authDatabaseConfigured: true,
					authDatabaseUrl: AUTH_DB_URL
				})
			)
		).toBe(true);

		expect(
			shouldUseStandardE2eSessionStore(
				makeConfig({
					architectureVariant: 'light',
					enableE2ePasswordAuth: true,
					e2eAuthStore: 'postgres',
					authDatabaseConfigured: true,
					authDatabaseUrl: AUTH_DB_URL
				})
			)
		).toBe(false);

		expect(
			shouldUseStandardE2eSessionStore(
				makeConfig({
					architectureVariant: 'standard',
					enableE2ePasswordAuth: true,
					e2eAuthStore: 'postgres',
					authDatabaseConfigured: false,
					authDatabaseUrl: ''
				})
			)
		).toBe(false);

		expect(
			shouldUseStandardE2eSessionStore(
				makeConfig({
					architectureVariant: 'standard',
					enableE2ePasswordAuth: false,
					e2eAuthStore: 'postgres',
					authDatabaseConfigured: true,
					authDatabaseUrl: AUTH_DB_URL
				})
			)
		).toBe(false);
	});

	it('keeps the in-memory store for Standard + AUTH_DATABASE_URL + E2E auth without the explicit opt-in', () => {
		expect(shouldUseStandardE2eSessionStore(makeConfig(STANDARD_E2E_WITHOUT_OPT_IN))).toBe(false);
		expect(
			shouldUseStandardE2eSessionStore(
				makeConfig({ ...STANDARD_E2E_WITHOUT_OPT_IN, e2eAuthStore: 'memory' })
			)
		).toBe(false);
	});

	it('never opens the auth database from getAuth when E2E_AUTH_STORE is not postgres', async () => {
		for (const e2eAuthStore of [undefined, 'memory'] as const) {
			vi.clearAllMocks();
			getServerConfigMock.mockReturnValue(
				makeConfig({
					...STANDARD_E2E_WITHOUT_OPT_IN,
					e2eAuthStore,
					// A distinct mode key per iteration, so getAuth builds a new instance each time.
					e2eTestEmail: `e2e-${e2eAuthStore ?? 'unset'}@example.com`
				})
			);

			const auth = await getAuth();

			expect(createAuthSessionStoreMock).not.toHaveBeenCalled();
			expect(sqliteDatabaseMock).toHaveBeenCalledTimes(1);
			expect(sqliteDatabaseMock).toHaveBeenCalledWith(':memory:');
			expect(auth.options.session?.cookieCache).toEqual({
				enabled: true,
				maxAge: 60 * 60 * 24 * 7,
				strategy: 'jwe'
			});
		}
	});

	it('refuses E2E_AUTH_STORE=postgres without the Standard variant or AUTH_DATABASE_URL instead of falling back to memory', async () => {
		const invalid = [
			{ ...STANDARD_E2E_WITHOUT_OPT_IN, architectureVariant: 'light' as const },
			{ ...STANDARD_E2E_WITHOUT_OPT_IN, authDatabaseConfigured: false, authDatabaseUrl: '' }
		];
		for (const overrides of invalid) {
			getServerConfigMock.mockReturnValue(makeConfig({ ...overrides, e2eAuthStore: 'postgres' }));
			await expect(getAuth()).rejects.toThrow(
				'E2E_AUTH_STORE=postgres requires ARCHITECTURE_VARIANT=standard and AUTH_DATABASE_URL.'
			);
		}
		expect(createAuthSessionStoreMock).not.toHaveBeenCalled();
		expect(sqliteDatabaseMock).not.toHaveBeenCalled();
	});

	it('closes the PostgreSQL session store and rethrows when the E2E migrations fail', async () => {
		const closeMock = vi.fn(async () => {});
		createAuthSessionStoreMock.mockResolvedValueOnce({
			database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
			cookieCacheEnabled: false,
			close: closeMock
		});
		const migrationError = new Error('migration failed');
		runMigrationsMock.mockRejectedValueOnce(migrationError);
		getServerConfigMock.mockReturnValue(
			makeConfig({
				...STANDARD_E2E_WITHOUT_OPT_IN,
				e2eAuthStore: 'postgres',
				e2eTestEmail: 'e2e-migration-failure@example.com'
			})
		);

		await expect(getAuth()).rejects.toBe(migrationError);
		expect(createAuthSessionStoreMock).toHaveBeenCalledTimes(1);
		expect(closeMock).toHaveBeenCalledTimes(1);

		// The closed store is forgotten, so the next rebuild does not close it a second time.
		getServerConfigMock.mockReturnValue(makeConfig());
		await getAuth();
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('wires Standard E2E auth to createAuthSessionStore, disables cookieCache, runs migrations, seeds both verified users, and closes on rebuild', async () => {
		const memoryDb: Record<string, unknown[]> = {
			user: [],
			session: [],
			account: [],
			verification: []
		};
		const closeMock = vi.fn(async () => {});
		createAuthSessionStoreMock.mockResolvedValueOnce({
			database: memoryAdapter(memoryDb),
			cookieCacheEnabled: false,
			close: closeMock
		});

		const standardE2eConfig = makeConfig({
			architectureVariant: 'standard',
			enableE2ePasswordAuth: true,
			e2eAuthStore: 'postgres',
			authDatabaseConfigured: true,
			authDatabaseUrl: AUTH_DB_URL,
			e2eTestEmail: 'e2e@example.com',
			e2eTestPassword: 'e2e-password-1234',
			e2eTestEmail2: 'e2e-2@example.com',
			e2eTestPassword2: 'e2e-password-5678',
			allowedEmails: ['e2e-2@example.com']
		});
		getServerConfigMock.mockReturnValue(standardE2eConfig);

		const auth = await getAuth();

		expect(createAuthSessionStoreMock).toHaveBeenCalledTimes(1);
		expect(createAuthSessionStoreMock).toHaveBeenCalledWith(standardE2eConfig);
		expect(getMigrationsMock).toHaveBeenCalledTimes(1);
		expect(runMigrationsMock).toHaveBeenCalledTimes(1);
		expect(auth.options.session?.cookieCache).toEqual({ enabled: false });
		expect(auth.options.account).toBe(ACCOUNT_OPTIONS);
		expect(auth.options.databaseHooks).toBe(AUTH_DATABASE_HOOKS);
		expect(auth.options.disabledPaths).toEqual(buildDisabledAuthPaths(standardE2eConfig));

		const { internalAdapter } = await auth.$context;
		const user1 = await internalAdapter.findUserByEmail('e2e@example.com');
		const user2 = await internalAdapter.findUserByEmail('e2e-2@example.com');
		expect(user1?.user.emailVerified).toBe(true);
		expect(user2?.user.emailVerified).toBe(true);
		expect(user1?.user.id).not.toBe(user2?.user.id);
		expect(isEmailAllowed(user1?.user.email, user1?.user.emailVerified, standardE2eConfig)).toBe(
			true
		);
		expect(isEmailAllowed(user2?.user.email, user2?.user.emailVerified, standardE2eConfig)).toBe(
			true
		);

		// Rebuilding auth with a different config closes the prior Standard session store cleanly.
		getServerConfigMock.mockReturnValue(makeConfig());
		await getAuth();
		expect(closeMock).toHaveBeenCalledTimes(1);
	});
});
