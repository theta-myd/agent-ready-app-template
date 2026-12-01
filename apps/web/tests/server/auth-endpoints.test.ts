import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { getMigrations } from 'better-auth/db/migration';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	ACCOUNT_OPTIONS,
	AUTH_BASE_PATH,
	AUTH_DATABASE_HOOKS,
	buildDisabledAuthPaths,
	buildSharedAuthOptions,
	hasSignedInProvider,
	isAllowedAuthHttpPath
} from '#lib/server/auth.js';
import type { ResolvedServerConfig } from '#lib/server/env.js';

const APP_ORIGIN = 'https://app.example.com';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

function makeConfig(overrides: Partial<ResolvedServerConfig> = {}): ResolvedServerConfig {
	return {
		architectureVariant: 'light',
		appUrl: APP_ORIGIN,
		betterAuthUrl: APP_ORIGIN,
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
		e2eTestPassword: 'e2e-test-password-1234',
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

function base64Url(value: unknown): string {
	return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function fakeIdToken(claims: Record<string, unknown>): string {
	return `${base64Url({ alg: 'RS256', typ: 'JWT' })}.${base64Url(claims)}.signature`;
}

function cookieHeader(response: Response): string {
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.join('; ');
}

function materializePath(templatePath: string, sampleSegment = 'sample-value'): string {
	return templatePath.replace(/:[^/]+/g, sampleSegment);
}

interface BetterAuthApiEndpoint {
	path?: string;
	options?: {
		method?: string | string[];
	};
}

function primaryMethod(endpoint: BetterAuthApiEndpoint): string {
	const method = endpoint.options?.method;
	if (Array.isArray(method)) return method[0] ?? 'GET';
	return method ?? 'GET';
}

function isEncryptedToken(value: unknown, plaintext: string): boolean {
	if (typeof value !== 'string' || value.length === 0 || value === plaintext) {
		return false;
	}
	return value.startsWith('$ba$') || (value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value));
}

function createMemoryDb() {
	return {
		user: [] as Record<string, unknown>[],
		session: [] as Record<string, unknown>[],
		account: [] as Record<string, unknown>[],
		verification: [] as Record<string, unknown>[]
	};
}

describe('auth HTTP endpoint allowlist and Better Auth endpoint enumeration', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('audits every endpoint on auth.api across production and E2E instances', async () => {
		const scenarios = [
			{
				name: 'production-like',
				config: makeConfig({ ...VALID_GOOGLE, ...VALID_COGNITO, ...VALID_MICROSOFT }),
				expectedAllowedTemplates: new Set(['/sign-in/social', '/callback/:id', '/error']),
				emailAndPassword: false
			},
			{
				name: 'e2e-mode',
				config: makeConfig({
					...VALID_GOOGLE,
					...VALID_COGNITO,
					...VALID_MICROSOFT,
					enableE2ePasswordAuth: true
				}),
				expectedAllowedTemplates: new Set([
					'/sign-in/social',
					'/callback/:id',
					'/error',
					'/sign-in/email'
				]),
				emailAndPassword: true
			}
		];

		for (const scenario of scenarios) {
			const db = createMemoryDb();
			const shared = buildSharedAuthOptions(scenario.config);
			const auth = betterAuth({
				...shared,
				database: memoryAdapter(db),
				...(scenario.emailAndPassword ? { emailAndPassword: { enabled: true } } : {})
			});

			const disabledSet = new Set(buildDisabledAuthPaths(scenario.config));
			const endpoints = Object.entries(auth.api) as Array<[string, BetterAuthApiEndpoint]>;
			expect(endpoints.length).toBeGreaterThan(20);

			for (const [key, endpoint] of endpoints) {
				if (!endpoint?.path) {
					continue;
				}

				const templatePath = endpoint.path;
				const isAllowedTemplate = scenario.expectedAllowedTemplates.has(templatePath);

				if (isAllowedTemplate) {
					const concreteSubpath =
						templatePath === '/callback/:id' ? '/callback/google' : templatePath;
					expect(
						isAllowedAuthHttpPath(`${AUTH_BASE_PATH}${concreteSubpath}`, scenario.config),
						`${scenario.name}: expected ${key} (${templatePath}) to be allowlisted`
					).toBe(true);
					expect(
						disabledSet.has(templatePath),
						`${scenario.name}: allowlisted ${key} (${templatePath}) must not be in disabledPaths`
					).toBe(false);
					continue;
				}

				// Every non-allowlisted Better Auth endpoint must be blocked by the HTTP allowlist gate.
				const concretePath = `${AUTH_BASE_PATH}${materializePath(templatePath)}`;
				expect(
					isAllowedAuthHttpPath(concretePath, scenario.config),
					`${scenario.name}: non-allowlisted ${key} (${templatePath}) must be rejected by isAllowedAuthHttpPath`
				).toBe(false);

				// Every static non-allowlisted endpoint must also be explicitly listed in disabledPaths
				// (so a Better Auth upgrade adding a new endpoint fails this test until reviewed) and
				// rejected with 404 by Better Auth's router.
				if (!templatePath.includes(':')) {
					expect(
						disabledSet.has(templatePath),
						`${scenario.name}: static endpoint ${key} (${templatePath}) missing from disabledPaths`
					).toBe(true);

					const method = primaryMethod(endpoint);
					const res = await auth.handler(
						new Request(`${APP_ORIGIN}${concretePath}`, {
							method,
							headers: method === 'POST' ? { origin: APP_ORIGIN } : undefined
						})
					);
					expect(
						res.status,
						`${scenario.name}: disabled static endpoint ${key} (${templatePath}) must return 404`
					).toBe(404);
				}
			}
		}
	});

	it('blocks all sensitive endpoints and unconfigured or malformed callback paths', async () => {
		const googleOnlyConfig = makeConfig(VALID_GOOGLE);
		const auth = betterAuth({
			...buildSharedAuthOptions(googleOnlyConfig),
			database: memoryAdapter(createMemoryDb())
		});

		const sensitivePaths = [
			'/api/auth/get-access-token',
			'/api/auth/refresh-token',
			'/api/auth/account-info',
			'/api/auth/list-sessions',
			'/api/auth/link-social',
			'/api/auth/unlink-account',
			'/api/auth/update-user',
			'/api/auth/revoke-session',
			'/api/auth/revoke-sessions',
			'/api/auth/revoke-other-sessions',
			'/api/auth/delete-user',
			'/api/auth/delete-user/callback',
			'/api/auth/reset-password/some-token',
			'/api/auth/oauth2/callback/google',
			'/api/auth/sign-in/email',
			'/api/auth/sign-up/email',
			'/api/auth/sign-out',
			'/api/auth/list-accounts',
			'/api/auth/ok'
		];

		for (const path of sensitivePaths) {
			expect(isAllowedAuthHttpPath(path, googleOnlyConfig), path).toBe(false);
		}

		// Static disabled paths also return 404 directly from Better Auth's handler.
		for (const [path, method] of [
			['/api/auth/get-access-token', 'POST'],
			['/api/auth/refresh-token', 'POST'],
			['/api/auth/account-info', 'GET'],
			['/api/auth/list-sessions', 'GET'],
			['/api/auth/link-social', 'POST'],
			['/api/auth/unlink-account', 'POST'],
			['/api/auth/update-user', 'POST'],
			['/api/auth/revoke-session', 'POST'],
			['/api/auth/revoke-sessions', 'POST'],
			['/api/auth/revoke-other-sessions', 'POST'],
			['/api/auth/delete-user', 'POST'],
			['/api/auth/delete-user/callback', 'GET'],
			['/api/auth/sign-in/email', 'POST']
		] as const) {
			const response = await auth.handler(
				new Request(`${APP_ORIGIN}${path}`, {
					method,
					headers: method === 'POST' ? { origin: APP_ORIGIN } : undefined
				})
			);
			expect(response.status, `${method} ${path}`).toBe(404);
		}

		// Callback path validation: only configured single-segment providers pass.
		expect(isAllowedAuthHttpPath('/api/auth/callback/google', googleOnlyConfig)).toBe(true);
		expect(isAllowedAuthHttpPath('/api/auth/callback/cognito', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/microsoft', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/github', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/google/', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/google/extra', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/callback/google%2Fextra', googleOnlyConfig)).toBe(
			false
		);
		expect(isAllowedAuthHttpPath('/api/auth', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/', googleOnlyConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/error/', googleOnlyConfig)).toBe(false);
	});

	it('allows the required auth HTTP paths and gates /sign-in/email strictly to E2E mode', async () => {
		const prodConfig = makeConfig(VALID_GOOGLE);
		const prodAuth = betterAuth({
			...buildSharedAuthOptions(prodConfig),
			database: memoryAdapter(createMemoryDb())
		});

		for (const path of [
			'/api/auth/sign-in/social',
			'/api/auth/callback/google',
			'/api/auth/error'
		]) {
			expect(isAllowedAuthHttpPath(path, prodConfig), path).toBe(true);
		}
		expect(isAllowedAuthHttpPath('/api/auth/get-session', prodConfig)).toBe(false);
		expect(isAllowedAuthHttpPath('/api/auth/sign-in/email', prodConfig)).toBe(false);

		const socialStart = await prodAuth.handler(
			new Request(`${APP_ORIGIN}/api/auth/sign-in/social`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
				body: JSON.stringify({ provider: 'google', callbackURL: '/' })
			})
		);
		expect(socialStart.status).toBe(200);

		const errorPage = await prodAuth.handler(new Request(`${APP_ORIGIN}/api/auth/error`));
		expect(errorPage.status).toBe(200);

		// The session is read on the server only; the HTTP endpoint would expose the session token.
		const sessionRes = await prodAuth.handler(new Request(`${APP_ORIGIN}/api/auth/get-session`));
		expect(sessionRes.status).toBe(404);

		const blockedEmail = await prodAuth.handler(
			new Request(`${APP_ORIGIN}/api/auth/sign-in/email`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
				body: JSON.stringify({ email: 'e2e@example.com', password: 'e2e-test-password-1234' })
			})
		);
		expect(blockedEmail.status).toBe(404);

		// E2E mode enables `/api/auth/sign-in/email` while keeping `/api/auth/sign-up/email` closed.
		const e2eConfig = makeConfig({ enableE2ePasswordAuth: true });
		expect(isAllowedAuthHttpPath('/api/auth/sign-in/email', e2eConfig)).toBe(true);
		expect(isAllowedAuthHttpPath('/api/auth/sign-up/email', e2eConfig)).toBe(false);

		const e2eAuth = betterAuth({
			...buildSharedAuthOptions(e2eConfig),
			database: memoryAdapter(createMemoryDb()),
			emailAndPassword: { enabled: true }
		});
		await e2eAuth.api.signUpEmail({
			body: {
				name: 'Local E2E User',
				email: e2eConfig.e2eTestEmail,
				password: e2eConfig.e2eTestPassword
			}
		});

		const allowedEmail = await e2eAuth.handler(
			new Request(`${APP_ORIGIN}/api/auth/sign-in/email`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
				body: JSON.stringify({
					email: e2eConfig.e2eTestEmail,
					password: e2eConfig.e2eTestPassword
				})
			})
		);
		expect(allowedEmail.status).toBe(200);
	});

	it('keeps server-side auth.api calls working despite disabledPaths', async () => {
		const e2eConfig = makeConfig({ enableE2ePasswordAuth: true });
		const auth = betterAuth({
			...buildSharedAuthOptions(e2eConfig),
			database: memoryAdapter(createMemoryDb()),
			emailAndPassword: { enabled: true }
		});

		// 1. Server-side E2E user seeding still works while HTTP /sign-up/email is 404.
		const signUpRes = await auth.api.signUpEmail({
			body: {
				name: 'Local E2E User',
				email: e2eConfig.e2eTestEmail,
				password: e2eConfig.e2eTestPassword
			},
			asResponse: true
		});
		expect(signUpRes.status).toBe(200);
		const signedCookie = cookieHeader(signUpRes);
		expect(signedCookie).toContain('session_token=');

		// 2. Server-side getSession works.
		const session = await auth.api.getSession({
			headers: new Headers({ cookie: signedCookie })
		});
		expect(session?.user.email).toBe(e2eConfig.e2eTestEmail);

		// 3. Server-side listUserAccounts + hasSignedInProvider work while HTTP /list-accounts is 404.
		const accounts = await auth.api.listUserAccounts({
			headers: new Headers({ cookie: signedCookie })
		});
		expect(accounts.map((a) => a.providerId)).toEqual(['credential']);
		expect(
			await hasSignedInProvider(
				auth as unknown as Parameters<typeof hasSignedInProvider>[0],
				new Headers({ cookie: signedCookie }),
				'credential',
				session?.user.id
			)
		).toBe(true);

		// 4. Server-side signOut works while HTTP /sign-out is 404.
		const signOutRes = await auth.api.signOut({
			headers: new Headers({ cookie: signedCookie }),
			asResponse: true
		});
		expect(signOutRes.status).toBe(200);
		expect(signOutRes.headers.getSetCookie().some((c) => /Max-Age=0/i.test(c))).toBe(true);
	});
});

describe('stored OAuth provider token protection', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('enables encryptOAuthTokens and strips idToken in databaseHooks while preserving other fields', async () => {
		expect(ACCOUNT_OPTIONS.encryptOAuthTokens).toBe(true);

		const now = new Date();
		const createResult = await AUTH_DATABASE_HOOKS.account.create.before({
			id: 'acc-1',
			accountId: 'google-sub-1',
			providerId: 'google',
			userId: 'user-1',
			accessToken: 'encrypted-access',
			refreshToken: 'encrypted-refresh',
			idToken: fakeIdToken({ sub: 'google-sub-1' }),
			scope: 'openid email profile',
			createdAt: now,
			updatedAt: now
		});
		expect(createResult).toEqual({
			data: {
				id: 'acc-1',
				accountId: 'google-sub-1',
				providerId: 'google',
				userId: 'user-1',
				accessToken: 'encrypted-access',
				refreshToken: 'encrypted-refresh',
				idToken: null,
				scope: 'openid email profile',
				createdAt: now,
				updatedAt: now
			}
		});

		const updateResult = await AUTH_DATABASE_HOOKS.account.update.before({
			providerId: 'google',
			accessToken: 'encrypted-access-2',
			idToken: fakeIdToken({ sub: 'google-sub-1' })
		});
		expect(updateResult).toEqual({
			data: {
				providerId: 'google',
				accessToken: 'encrypted-access-2',
				idToken: null
			}
		});
	});

	it('stores encrypted access/refresh tokens and null idToken across OAuth create and update', async () => {
		let callCount = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request) => {
				const url = input instanceof Request ? input.url : String(input);
				if (url !== GOOGLE_TOKEN_ENDPOINT) {
					throw new Error(`Unexpected outbound fetch: ${url}`);
				}
				callCount += 1;
				return Response.json({
					access_token: `plaintext-access-token-${callCount}`,
					refresh_token: `plaintext-refresh-token-${callCount}`,
					token_type: 'Bearer',
					expires_in: 3600,
					id_token: fakeIdToken({
						sub: 'google-sub-token-test',
						email: 'tokens@example.com',
						email_verified: true,
						name: 'Token Test'
					})
				});
			})
		);

		const db = createMemoryDb();
		const config = makeConfig(VALID_GOOGLE);
		const auth = betterAuth({
			...buildSharedAuthOptions(config),
			database: memoryAdapter(db)
		});

		const runGoogleSignIn = async () => {
			const start = await auth.handler(
				new Request(`${APP_ORIGIN}/api/auth/sign-in/social`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
					body: JSON.stringify({ provider: 'google', callbackURL: '/' })
				})
			);
			expect(start.status).toBe(200);
			const { url } = (await start.json()) as { url: string };
			const state = new URL(url).searchParams.get('state');
			return auth.handler(
				new Request(
					`${APP_ORIGIN}/api/auth/callback/google?code=test-code&state=${encodeURIComponent(state ?? '')}`,
					{ headers: { cookie: cookieHeader(start) } }
				)
			);
		};

		// First sign-in triggers account.create.before.
		const first = await runGoogleSignIn();
		expect(first.status).toBe(302);
		expect(first.headers.get('location')).toBe('/');
		expect(db.account).toHaveLength(1);
		expect(db.account[0]?.idToken).toBeNull();
		expect(isEncryptedToken(db.account[0]?.accessToken, 'plaintext-access-token-1')).toBe(true);
		expect(isEncryptedToken(db.account[0]?.refreshToken, 'plaintext-refresh-token-1')).toBe(true);
		const firstAccessCiphertext = db.account[0]?.accessToken;

		// Second sign-in triggers account.update.before.
		const second = await runGoogleSignIn();
		expect(second.status).toBe(302);
		expect(second.headers.get('location')).toBe('/');
		expect(db.account).toHaveLength(1);
		expect(db.account[0]?.idToken).toBeNull();
		expect(isEncryptedToken(db.account[0]?.accessToken, 'plaintext-access-token-2')).toBe(true);
		expect(isEncryptedToken(db.account[0]?.refreshToken, 'plaintext-refresh-token-2')).toBe(true);
		expect(db.account[0]?.accessToken).not.toBe(firstAccessCiphertext);
	});

	it.skipIf(typeof Bun === 'undefined')(
		'stores encrypted tokens and null idToken in a real bun:sqlite database',
		async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async (input: string | URL | Request) => {
					const url = input instanceof Request ? input.url : String(input);
					if (url !== GOOGLE_TOKEN_ENDPOINT) {
						throw new Error(`Unexpected outbound fetch: ${url}`);
					}
					return Response.json({
						access_token: 'sqlite-raw-access-token',
						refresh_token: 'sqlite-raw-refresh-token',
						token_type: 'Bearer',
						expires_in: 3600,
						id_token: fakeIdToken({
							sub: 'sqlite-google-sub',
							email: 'sqlite@example.com',
							email_verified: true,
							name: 'SQLite User'
						})
					});
				})
			);

			const { Database } = await import('bun:sqlite');
			const sqlite = new Database(':memory:');
			try {
				const config = makeConfig({ ...VALID_GOOGLE, enableE2ePasswordAuth: true });
				const options = {
					...buildSharedAuthOptions(config),
					database: sqlite,
					emailAndPassword: { enabled: true }
				};
				const { runMigrations } = await getMigrations(options);
				await runMigrations();
				const auth = betterAuth(options);

				const start = await auth.handler(
					new Request(`${APP_ORIGIN}/api/auth/sign-in/social`, {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: APP_ORIGIN },
						body: JSON.stringify({ provider: 'google', callbackURL: '/' })
					})
				);
				const { url } = (await start.json()) as { url: string };
				const state = new URL(url).searchParams.get('state');
				const callbackRes = await auth.handler(
					new Request(
						`${APP_ORIGIN}/api/auth/callback/google?code=sql-code&state=${encodeURIComponent(state ?? '')}`,
						{ headers: { cookie: cookieHeader(start) } }
					)
				);
				expect(callbackRes.status).toBe(302);

				const sqliteWithQuery = sqlite as unknown as {
					query(sql: string): { get(...params: unknown[]): unknown };
				};
				const row = sqliteWithQuery
					.query(
						'SELECT providerId, accessToken, refreshToken, idToken FROM account WHERE providerId = ?'
					)
					.get('google') as {
					providerId: string;
					accessToken: string | null;
					refreshToken: string | null;
					idToken: string | null;
				} | null;

				expect(row).not.toBeNull();
				expect(row?.idToken).toBeNull();
				expect(isEncryptedToken(row?.accessToken, 'sqlite-raw-access-token')).toBe(true);
				expect(isEncryptedToken(row?.refreshToken, 'sqlite-raw-refresh-token')).toBe(true);
			} finally {
				sqlite.close();
			}
		}
	);
});
