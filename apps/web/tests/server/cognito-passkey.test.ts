import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedServerConfig } from '#lib/server/env.js';

const { getServerConfigMock, getAuthMock, resolveSignedInCognitoSubjectMock } = vi.hoisted(() => ({
	getServerConfigMock: vi.fn<() => ResolvedServerConfig>(),
	getAuthMock: vi.fn(),
	resolveSignedInCognitoSubjectMock: vi.fn<() => Promise<string | null>>()
}));

vi.mock('#lib/server/env.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/env.js')>();
	return {
		...actual,
		getServerConfig: getServerConfigMock
	};
});

vi.mock('#lib/server/auth.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/auth.js')>();
	return {
		...actual,
		getAuth: getAuthMock,
		resolveSignedInCognitoSubject: resolveSignedInCognitoSubjectMock
	};
});

import {
	buildClearPasskeyCookieHeaders,
	buildCognitoPasskeyAddUrl,
	CognitoPasskeyApiError,
	defaultPasskeyRateLimiter,
	deleteCognitoPasskeyVerified,
	exchangePasskeyAuthorizationCode,
	getPasskeyCookieName,
	isPasskeyManagementEnabled,
	listCognitoPasskeys,
	normalizeCognitoErrorType,
	PASSKEY_ADMIN_SCOPE,
	PASSKEY_CALLBACK_PATH,
	PASSKEY_PAGE_PATH,
	PASSKEY_TOKEN_COOKIE_MAX_AGE_SECONDS,
	PasskeyRateLimiter,
	parsePasskeyEnrollmentResult,
	parsePasskeyNotice,
	readAndVerifyPasskeyStateCookie,
	readPasskeyTokenCookie,
	sealPasskeyTokenCookie,
	startPasskeyAuthorization,
	validateCognitoPasskeyAccessToken,
	verifyPasskeyEnrollPendingCookie
} from '#lib/server/cognito-passkey.js';
import {
	actions as passkeyActions,
	load as passkeyLoad
} from '../../src/routes/(app)/account/passkey/+page.server.js';
import { GET as passkeyCallbackGet } from '../../src/routes/(app)/account/passkey/callback/+server.js';

function makeConfig(overrides: Partial<ResolvedServerConfig> = {}): ResolvedServerConfig {
	return {
		architectureVariant: 'light',
		appUrl: 'https://app.example.com',
		betterAuthUrl: 'https://app.example.com',
		betterAuthSecret: 'unit-test-only-secret-000000000000',
		betterAuthSecretConfigured: true,
		googleClientId: '',
		googleClientSecret: '',
		googleOAuthConfigured: false,
		cognitoClientId: 'cognito-client-id-123',
		cognitoClientSecret: 'cognito-client-secret-456',
		cognitoDomain: 'auth.app.example.com',
		cognitoRegion: 'ap-northeast-1',
		cognitoUserPoolId: 'ap-northeast-1_Pool123',
		cognitoConfigured: true,
		cognitoPasskeyManagementEnabled: true,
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

function makeJwt(claims: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
	return `${header}.${payload}.signature`;
}

function makeValidAccessToken(
	config: ResolvedServerConfig,
	overrides: Record<string, unknown> = {}
): string {
	const nowSec = Math.floor(Date.now() / 1000);
	return makeJwt({
		sub: 'cognito-sub-1',
		client_id: config.cognitoClientId,
		iss: `https://cognito-idp.${config.cognitoRegion}.amazonaws.com/${config.cognitoUserPoolId}`,
		token_use: 'access',
		scope: PASSKEY_ADMIN_SCOPE,
		exp: nowSec + 3600,
		...overrides
	});
}

function createCookieJar(initial: Record<string, string> = {}) {
	const store = new Map<string, string>(Object.entries(initial));
	const deleted: Array<{ name: string; opts: unknown }> = [];
	const setCalls: Array<{ name: string; value: string; opts: unknown }> = [];
	return {
		store,
		deleted,
		setCalls,
		cookies: {
			get: (name: string) => store.get(name),
			set: (name: string, value: string, opts: unknown) => {
				store.set(name, value);
				setCalls.push({ name, value, opts });
			},
			delete: (name: string, opts: unknown) => {
				store.delete(name);
				deleted.push({ name, opts });
			}
		}
	};
}

describe('cognito-passkey core helpers', () => {
	it('gates feature strictly on cognitoConfigured, cognitoPasskeyManagementEnabled, and valid AWS region', () => {
		expect(isPasskeyManagementEnabled(makeConfig())).toBe(true);
		expect(isPasskeyManagementEnabled(makeConfig({ cognitoPasskeyManagementEnabled: false }))).toBe(
			false
		);
		expect(isPasskeyManagementEnabled(makeConfig({ cognitoConfigured: false }))).toBe(false);
		expect(
			isPasskeyManagementEnabled(makeConfig({ cognitoRegion: 'ap-northeast-1.evil.example' }))
		).toBe(false);
	});

	it('uses __Secure- prefix on HTTPS, plain names on HTTP, and builds clear headers for logout', () => {
		const httpsConfig = makeConfig({ betterAuthUrl: 'https://app.example.com' });
		expect(getPasskeyCookieName('token', httpsConfig)).toBe('__Secure-arat_passkey_token');
		expect(buildClearPasskeyCookieHeaders(httpsConfig)).toEqual([
			'__Secure-arat_passkey_state=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
			'__Secure-arat_passkey_token=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
			'__Secure-arat_passkey_enroll=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure'
		]);

		const httpConfig = makeConfig({ betterAuthUrl: 'http://localhost:5173' });
		expect(getPasskeyCookieName('token', httpConfig)).toBe('arat_passkey_token');
		expect(buildClearPasskeyCookieHeaders(httpConfig)).toEqual([
			'arat_passkey_state=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax',
			'arat_passkey_token=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax',
			'arat_passkey_enroll=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax'
		]);
	});

	it('builds step-up authorize URL without openid, supports prompt=login, and binds encrypted state cookie', () => {
		const config = makeConfig();
		const nowSec = 1_750_000_000;
		const started = startPasskeyAuthorization(config, 'user-1', 'cognito-sub-1', {
			forceLogin: false,
			nowSec
		});
		const url = new URL(started.authorizeUrl);
		expect(url.origin).toBe('https://auth.app.example.com');
		expect(url.pathname).toBe('/oauth2/authorize');
		expect(url.searchParams.get('response_type')).toBe('code');
		expect(url.searchParams.get('client_id')).toBe('cognito-client-id-123');
		expect(url.searchParams.get('redirect_uri')).toBe(
			`https://app.example.com${PASSKEY_CALLBACK_PATH}`
		);
		expect(url.searchParams.get('scope')).toBe(PASSKEY_ADMIN_SCOPE);
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('prompt')).toBeNull();
		const state = url.searchParams.get('state') ?? '';
		expect(state.length).toBeGreaterThan(20);

		const forced = startPasskeyAuthorization(config, 'user-1', 'cognito-sub-1', {
			forceLogin: true,
			nowSec
		});
		expect(new URL(forced.authorizeUrl).searchParams.get('prompt')).toBe('login');

		// Valid verification succeeds
		const verified = readAndVerifyPasskeyStateCookie(
			started.stateCookieValue,
			state,
			'user-1',
			'cognito-sub-1',
			config,
			nowSec + 10
		);
		expect(verified?.state).toBe(state);
		expect(verified?.codeVerifier.length).toBeGreaterThan(20);

		// Wrong state, wrong user, wrong sub, expired, tampered, or cross-purpose cookie all fail
		expect(
			readAndVerifyPasskeyStateCookie(
				started.stateCookieValue,
				'wrong-state',
				'user-1',
				'cognito-sub-1',
				config,
				nowSec + 10
			)
		).toBeNull();
		expect(
			readAndVerifyPasskeyStateCookie(
				started.stateCookieValue,
				state,
				'user-2',
				'cognito-sub-1',
				config,
				nowSec + 10
			)
		).toBeNull();
		expect(
			readAndVerifyPasskeyStateCookie(
				started.stateCookieValue,
				state,
				'user-1',
				'cognito-sub-other',
				config,
				nowSec + 10
			)
		).toBeNull();
		expect(
			readAndVerifyPasskeyStateCookie(
				started.stateCookieValue,
				state,
				'user-1',
				'cognito-sub-1',
				config,
				nowSec + 301
			)
		).toBeNull();
		expect(
			readPasskeyTokenCookie(started.stateCookieValue, 'user-1', 'cognito-sub-1', config, nowSec)
		).toBeNull();
	});

	it('caps sealed token cookie maxAge to <= 600s and enforces userId + sub binding', () => {
		const config = makeConfig();
		const nowSec = 1_750_000_000;
		const sealedLong = sealPasskeyTokenCookie(
			'tok-1',
			nowSec + 3600,
			'user-1',
			'cognito-sub-1',
			config,
			nowSec
		);
		expect(sealedLong?.maxAge).toBe(PASSKEY_TOKEN_COOKIE_MAX_AGE_SECONDS);
		expect(
			readPasskeyTokenCookie(sealedLong?.cookieValue, 'user-1', 'cognito-sub-1', config, nowSec + 5)
				?.accessToken
		).toBe('tok-1');
		expect(
			readPasskeyTokenCookie(sealedLong?.cookieValue, 'user-2', 'cognito-sub-1', config, nowSec + 5)
		).toBeNull();
		expect(
			readPasskeyTokenCookie(sealedLong?.cookieValue, 'user-1', 'cognito-sub-2', config, nowSec + 5)
		).toBeNull();

		const sealedShort = sealPasskeyTokenCookie(
			'tok-2',
			nowSec + 120,
			'user-1',
			'cognito-sub-1',
			config,
			nowSec
		);
		expect(sealedShort?.maxAge).toBe(120);
		expect(
			sealPasskeyTokenCookie('tok-3', nowSec - 1, 'user-1', 'cognito-sub-1', config, nowSec)
		).toBeNull();

		// Oversized access tokens (e.g. many Cognito groups) fail closed instead of being silently dropped by browsers
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(
				sealPasskeyTokenCookie(
					'x'.repeat(3000),
					nowSec + 3600,
					'user-1',
					'cognito-sub-1',
					config,
					nowSec
				)
			).toBeNull();
			expect(warnSpy).toHaveBeenCalledTimes(1);
			expect(warnSpy.mock.calls[0]?.join(' ')).not.toContain('xxxx');
		} finally {
			warnSpy.mockRestore();
		}
	});

	it('validates Cognito access token claims per OIDC Core 3.1.3.7 without JWKS fetch', () => {
		const config = makeConfig();
		const nowSec = 1_750_000_000;
		const validClaims = {
			sub: 'cognito-sub-1',
			client_id: config.cognitoClientId,
			iss: `https://cognito-idp.${config.cognitoRegion}.amazonaws.com/${config.cognitoUserPoolId}`,
			token_use: 'access',
			scope: `openid ${PASSKEY_ADMIN_SCOPE}`,
			exp: nowSec + 1800
		};

		expect(
			validateCognitoPasskeyAccessToken(makeJwt(validClaims), 'cognito-sub-1', config, nowSec)
		).toEqual({ ok: true, exp: nowSec + 1800 });

		expect(
			validateCognitoPasskeyAccessToken(
				makeJwt({ ...validClaims, sub: 'someone-else' }),
				'cognito-sub-1',
				config,
				nowSec
			)
		).toEqual({ ok: false, reason: 'sub_mismatch' });

		expect(
			validateCognitoPasskeyAccessToken(
				makeJwt({ ...validClaims, scope: 'openid profile email' }),
				'cognito-sub-1',
				config,
				nowSec
			)
		).toEqual({ ok: false, reason: 'missing_scope' });

		expect(
			validateCognitoPasskeyAccessToken(
				makeJwt({ ...validClaims, exp: nowSec - 1 }),
				'cognito-sub-1',
				config,
				nowSec
			)
		).toEqual({ ok: false, reason: 'expired' });

		for (const bad of [
			makeJwt({ ...validClaims, token_use: 'id' }),
			makeJwt({ ...validClaims, client_id: 'other-client' }),
			makeJwt({ ...validClaims, iss: 'https://cognito-idp.us-east-1.amazonaws.com/other' }),
			'not-a-jwt'
		]) {
			expect(validateCognitoPasskeyAccessToken(bad, 'cognito-sub-1', config, nowSec)).toEqual({
				ok: false,
				reason: 'invalid_token'
			});
		}
	});

	it('parses /passkeys/add result strictly and treats unknown or repeated values as failed', () => {
		expect(
			parsePasskeyEnrollmentResult(new URL('https://app.example.com/account/passkey'))
		).toBeNull();
		expect(
			parsePasskeyEnrollmentResult(
				new URL('https://app.example.com/account/passkey?result=success')
			)
		).toBe('success');
		expect(
			parsePasskeyEnrollmentResult(
				new URL('https://app.example.com/account/passkey?result=invalid_session')
			)
		).toBe('invalid_session');
		expect(
			parsePasskeyEnrollmentResult(
				new URL('https://app.example.com/account/passkey?result=application_error')
			)
		).toBe('application_error');
		expect(
			parsePasskeyEnrollmentResult(
				new URL('https://app.example.com/account/passkey?result=cancelled')
			)
		).toBe('failed');
		expect(
			parsePasskeyEnrollmentResult(
				new URL('https://app.example.com/account/passkey?result=success&result=success')
			)
		).toBe('failed');

		expect(
			parsePasskeyNotice(new URL('https://app.example.com/account/passkey?notice=sub_mismatch'))
		).toBe('sub_mismatch');
		expect(
			parsePasskeyNotice(new URL('https://app.example.com/account/passkey?notice=evil'))
		).toBeNull();
		expect(buildCognitoPasskeyAddUrl(makeConfig())).toBe(
			'https://auth.app.example.com/passkeys/add?client_id=cognito-client-id-123&redirect_uri=https%3A%2F%2Fapp.example.com%2Faccount%2Fpasskey'
		);
	});

	it('exchanges authorization codes via Basic auth, discards refresh/id tokens, and enforces write rate limits', async () => {
		const config = makeConfig();
		const limiter = new PasskeyRateLimiter({
			read: { limit: 10, windowMs: 60_000 },
			write: { limit: 1, windowMs: 60_000 }
		});
		const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			expect(String(input)).toBe('https://auth.app.example.com/oauth2/token');
			expect(init?.redirect).toBe('error');
			const headers = init?.headers as Record<string, string>;
			expect(headers.authorization).toBe(
				`Basic ${Buffer.from('cognito-client-id-123:cognito-client-secret-456').toString('base64')}`
			);
			return Response.json({
				access_token: 'fresh-access-token',
				refresh_token: 'must-be-discarded',
				id_token: 'must-be-discarded'
			});
		});

		const token = await exchangePasskeyAuthorizationCode('code-1', 'verifier-1', 'user-1', config, {
			fetch: fetchMock as unknown as typeof fetch,
			rateLimiter: limiter
		});
		expect(token).toBe('fresh-access-token');

		await expect(
			exchangePasskeyAuthorizationCode('code-2', 'verifier-2', 'user-1', config, {
				fetch: fetchMock as unknown as typeof fetch,
				rateLimiter: limiter
			})
		).rejects.toMatchObject({ kind: 'rate_limited' });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('lists passkeys with fixed X-Amz-Target, epoch-second CreatedAt parsing, NextToken pagination cap, and per-page rate limit', async () => {
		const config = makeConfig();
		const limiter = new PasskeyRateLimiter({
			read: { limit: 10, windowMs: 60_000 },
			write: { limit: 5, windowMs: 60_000 }
		});
		let pageCalls = 0;
		const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			pageCalls += 1;
			expect(String(input)).toBe('https://cognito-idp.ap-northeast-1.amazonaws.com/');
			expect(init?.redirect).toBe('error');
			const headers = init?.headers as Record<string, string>;
			expect(headers['content-type']).toBe('application/x-amz-json-1.1');
			expect(headers['x-amz-target']).toBe(
				'AWSCognitoIdentityProviderService.ListWebAuthnCredentials'
			);

			if (pageCalls === 1) {
				return Response.json({
					Credentials: [
						{
							CredentialId: 'cred-1',
							FriendlyCredentialName: 'MacBook Pro',
							AuthenticatorAttachment: 'platform',
							AuthenticatorTransports: ['internal', 'hybrid'],
							CreatedAt: 1736293876.115
						}
					],
					NextToken: 'page-2-token'
				});
			}
			return Response.json({
				Credentials: [
					{
						CredentialId: 'cred-2',
						FriendlyCredentialName: 'YubiKey',
						AuthenticatorAttachment: 'cross-platform',
						AuthenticatorTransports: ['usb'],
						CreatedAt: 1736294000
					}
				]
			});
		});

		const list = await listCognitoPasskeys('access-tok', 'user-1', config, {
			fetch: fetchMock as unknown as typeof fetch,
			rateLimiter: limiter
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(list).toEqual([
			{
				credentialId: 'cred-1',
				friendlyCredentialName: 'MacBook Pro',
				authenticatorAttachment: 'platform',
				authenticatorTransports: ['internal', 'hybrid'],
				createdAt: new Date(Math.round(1736293876.115 * 1000)).toISOString()
			},
			{
				credentialId: 'cred-2',
				friendlyCredentialName: 'YubiKey',
				authenticatorAttachment: 'cross-platform',
				authenticatorTransports: ['usb'],
				createdAt: new Date(1736294000 * 1000).toISOString()
			}
		]);

		// Page cap prevents unbounded loops even if Cognito always returns a NextToken.
		const infiniteFetch = vi.fn(async () =>
			Response.json({
				Credentials: [{ CredentialId: `c-${Math.random()}` }],
				NextToken: 'always-more'
			})
		);
		await listCognitoPasskeys('access-tok', 'user-2', config, {
			fetch: infiniteFetch as unknown as typeof fetch,
			rateLimiter: limiter
		});
		expect(infiniteFetch).toHaveBeenCalledTimes(5);
	});

	it('normalizes Cognito error types without exposing raw messages and maps auth/not-found errors', async () => {
		expect(
			normalizeCognitoErrorType('com.amazonaws.cognito.idp#NotAuthorizedException:http://...')
		).toBe('NotAuthorizedException');
		expect(normalizeCognitoErrorType('ResourceNotFoundException')).toBe(
			'ResourceNotFoundException'
		);

		const config = makeConfig();
		for (const errorType of [
			'NotAuthorizedException',
			'UserNotFoundException',
			'UserNotConfirmedException',
			'PasswordResetRequiredException'
		]) {
			const fetchMock = vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							__type: `com.amazonaws.cognito.idp#${errorType}`,
							message: 'SECRET_INTERNAL_MESSAGE_MUST_NOT_LEAK'
						}),
						{ status: 400 }
					)
			);
			try {
				await listCognitoPasskeys('tok', `user-${errorType}`, config, {
					fetch: fetchMock as unknown as typeof fetch,
					rateLimiter: new PasskeyRateLimiter()
				});
				expect.unreachable();
			} catch (err) {
				expect(err).toBeInstanceOf(CognitoPasskeyApiError);
				expect((err as CognitoPasskeyApiError).kind).toBe('reauth_required');
				expect((err as Error).message).not.toContain('SECRET_INTERNAL_MESSAGE_MUST_NOT_LEAK');
			}
		}

		// Also reads x-amzn-errortype header when body lacks __type
		const headerOnlyError = vi.fn(
			async () =>
				new Response('', {
					status: 400,
					headers: { 'x-amzn-errortype': 'TooManyRequestsException:' }
				})
		);
		await expect(
			listCognitoPasskeys('tok', 'user-header', config, {
				fetch: headerOnlyError as unknown as typeof fetch,
				rateLimiter: new PasskeyRateLimiter()
			})
		).rejects.toMatchObject({ kind: 'rate_limited' });
	});

	it('re-lists before deleting, refuses unknown IDs, enforces limiter before delete, and maps ResourceNotFoundException to already_deleted', async () => {
		const config = makeConfig();
		const targets: string[] = [];
		const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			const target = ((init?.headers ?? {}) as Record<string, string>)['x-amz-target'] ?? '';
			targets.push(target);
			if (target.endsWith('.ListWebAuthnCredentials')) {
				return Response.json({ Credentials: [{ CredentialId: 'cred-present' }] });
			}
			return Response.json({});
		});

		// Unknown ID -> refuses without calling DeleteWebAuthnCredential
		expect(
			await deleteCognitoPasskeyVerified('tok', 'cred-unknown', 'user-1', config, {
				fetch: fetchMock as unknown as typeof fetch,
				rateLimiter: new PasskeyRateLimiter()
			})
		).toBe('not_found');
		expect(targets).toEqual(['AWSCognitoIdentityProviderService.ListWebAuthnCredentials']);

		// Present ID -> lists then deletes
		targets.length = 0;
		expect(
			await deleteCognitoPasskeyVerified('tok', 'cred-present', 'user-1', config, {
				fetch: fetchMock as unknown as typeof fetch,
				rateLimiter: new PasskeyRateLimiter()
			})
		).toBe('deleted');
		expect(targets).toEqual([
			'AWSCognitoIdentityProviderService.ListWebAuthnCredentials',
			'AWSCognitoIdentityProviderService.DeleteWebAuthnCredential'
		]);

		// ResourceNotFoundException during delete -> already_deleted
		const raceFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			const target = ((init?.headers ?? {}) as Record<string, string>)['x-amz-target'] ?? '';
			if (target.endsWith('.ListWebAuthnCredentials')) {
				return Response.json({ Credentials: [{ CredentialId: 'cred-race' }] });
			}
			return new Response(JSON.stringify({ __type: 'ResourceNotFoundException' }), { status: 400 });
		});
		expect(
			await deleteCognitoPasskeyVerified('tok', 'cred-race', 'user-1', config, {
				fetch: raceFetch as unknown as typeof fetch,
				rateLimiter: new PasskeyRateLimiter()
			})
		).toBe('already_deleted');

		// Write limiter exhausted after re-list -> blocks delete call
		const tightLimiter = new PasskeyRateLimiter({
			read: { limit: 10, windowMs: 60_000 },
			write: { limit: 0, windowMs: 60_000 }
		});
		await expect(
			deleteCognitoPasskeyVerified('tok', 'cred-present', 'user-1', config, {
				fetch: fetchMock as unknown as typeof fetch,
				rateLimiter: tightLimiter
			})
		).rejects.toMatchObject({ kind: 'rate_limited' });
	});
});

describe('/account/passkey routes and callback', () => {
	const signedInUser = {
		id: 'user-1',
		email: 'allowed@example.com',
		name: 'Allowed User',
		emailVerified: true
	};

	beforeEach(() => {
		vi.clearAllMocks();
		defaultPasskeyRateLimiter.reset();
		getServerConfigMock.mockReturnValue(makeConfig());
		getAuthMock.mockResolvedValue({ api: {} });
		resolveSignedInCognitoSubjectMock.mockResolvedValue('cognito-sub-1');
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('returns 404 when feature gate is off or user has no fail-closed Cognito subject', async () => {
		getServerConfigMock.mockReturnValue(makeConfig({ cognitoPasskeyManagementEnabled: false }));
		const jar = createCookieJar();
		await expect(
			passkeyLoad({
				locals: { user: signedInUser },
				request: new Request('https://app.example.com/account/passkey'),
				cookies: jar.cookies,
				url: new URL('https://app.example.com/account/passkey'),
				setHeaders: vi.fn()
			} as unknown as Parameters<typeof passkeyLoad>[0])
		).rejects.toMatchObject({ status: 404 });

		getServerConfigMock.mockReturnValue(makeConfig());
		resolveSignedInCognitoSubjectMock.mockResolvedValueOnce(null);
		await expect(
			passkeyCallbackGet({
				locals: { user: signedInUser },
				request: new Request('https://app.example.com/account/passkey/callback?code=a&state=b'),
				cookies: jar.cookies,
				url: new URL('https://app.example.com/account/passkey/callback?code=a&state=b'),
				setHeaders: vi.fn()
			} as unknown as Parameters<typeof passkeyCallbackGet>[0])
		).rejects.toMatchObject({ status: 404 });

		// All four form actions also return 404 when the gate is off or Cognito sub is unresolved
		const actionNames = ['authorize', 'reauthorize', 'enroll', 'delete'] as const;
		for (const scenario of ['gate-off', 'no-sub'] as const) {
			if (scenario === 'gate-off') {
				getServerConfigMock.mockReturnValue(makeConfig({ cognitoPasskeyManagementEnabled: false }));
				resolveSignedInCognitoSubjectMock.mockResolvedValue('cognito-sub-1');
			} else {
				getServerConfigMock.mockReturnValue(makeConfig());
				resolveSignedInCognitoSubjectMock.mockResolvedValue(null);
			}
			for (const name of actionNames) {
				await expect(
					passkeyActions[name]({
						locals: { user: signedInUser },
						request: new Request(`https://app.example.com/account/passkey?/${name}`, {
							method: 'POST'
						}),
						cookies: jar.cookies
					} as unknown as Parameters<(typeof passkeyActions)[typeof name]>[0]),
					`${scenario}:${name}`
				).rejects.toMatchObject({ status: 404 });
			}
		}
	});

	it('never redirects on GET /account/passkey and ignores spoofed ?result=success without pending cookie', async () => {
		const jar = createCookieJar();
		const res = await passkeyLoad({
			locals: { user: signedInUser },
			request: new Request('https://app.example.com/account/passkey?result=success'),
			cookies: jar.cookies,
			url: new URL('https://app.example.com/account/passkey?result=success'),
			setHeaders: vi.fn()
		} as unknown as Parameters<typeof passkeyLoad>[0]);

		expect(res).toEqual({
			authorized: false,
			credentials: [],
			enrollResult: null,
			notice: null,
			loadError: null
		});
	});

	it('redirects to Cognito /oauth2/authorize on ?/authorize and adds prompt=login on ?/reauthorize', async () => {
		const config = makeConfig();
		const jar = createCookieJar();

		try {
			await passkeyActions.authorize({
				locals: { user: signedInUser },
				request: new Request('https://app.example.com/account/passkey?/authorize', {
					method: 'POST'
				}),
				cookies: jar.cookies
			} as unknown as Parameters<typeof passkeyActions.authorize>[0]);
			expect.unreachable();
		} catch (err) {
			const redirectErr = err as { status: number; location: string };
			expect(redirectErr.status).toBe(303);
			const url = new URL(redirectErr.location);
			expect(url.origin).toBe(`https://${config.cognitoDomain}`);
			expect(url.pathname).toBe('/oauth2/authorize');
			expect(url.searchParams.get('prompt')).toBeNull();
			expect(jar.store.has(getPasskeyCookieName('state', config))).toBe(true);
		}

		try {
			await passkeyActions.reauthorize({
				locals: { user: signedInUser },
				request: new Request('https://app.example.com/account/passkey?/reauthorize', {
					method: 'POST'
				}),
				cookies: jar.cookies
			} as unknown as Parameters<typeof passkeyActions.reauthorize>[0]);
			expect.unreachable();
		} catch (err) {
			const redirectErr = err as { status: number; location: string };
			expect(redirectErr.status).toBe(303);
			const url = new URL(redirectErr.location);
			expect(url.origin).toBe(`https://${config.cognitoDomain}`);
			expect(url.searchParams.get('prompt')).toBe('login');
		}
	});

	it('blocks ?/enroll without a valid passkey token cookie and sets pending cookie once authorized', async () => {
		const config = makeConfig();
		const emptyJar = createCookieJar();
		const refused = await passkeyActions.enroll({
			locals: { user: signedInUser },
			request: new Request('https://app.example.com/account/passkey?/enroll', { method: 'POST' }),
			cookies: emptyJar.cookies
		} as unknown as Parameters<typeof passkeyActions.enroll>[0]);
		expect(refused).toMatchObject({ status: 401, data: { actionError: 'reauth_required' } });

		const sealed = sealPasskeyTokenCookie(
			makeValidAccessToken(config),
			Math.floor(Date.now() / 1000) + 3600,
			signedInUser.id,
			'cognito-sub-1',
			config
		);
		const authJar = createCookieJar({
			[getPasskeyCookieName('token', config)]: sealed?.cookieValue ?? ''
		});

		await expect(
			passkeyActions.enroll({
				locals: { user: signedInUser },
				request: new Request('https://app.example.com/account/passkey?/enroll', { method: 'POST' }),
				cookies: authJar.cookies
			} as unknown as Parameters<typeof passkeyActions.enroll>[0])
		).rejects.toMatchObject({
			status: 303,
			location: buildCognitoPasskeyAddUrl(config)
		});

		const enrollCookie = authJar.store.get(getPasskeyCookieName('enroll', config));
		expect(
			verifyPasskeyEnrollPendingCookie(enrollCookie, signedInUser.id, 'cognito-sub-1', config)
		).toBe(true);

		// Returning with ?result=success consumes the pending cookie and shows success once
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ Credentials: [] }))
		);
		const afterReturn = await passkeyLoad({
			locals: { user: signedInUser },
			request: new Request('https://app.example.com/account/passkey?result=success'),
			cookies: authJar.cookies,
			url: new URL('https://app.example.com/account/passkey?result=success'),
			setHeaders: vi.fn()
		} as unknown as Parameters<typeof passkeyLoad>[0]);
		expect(afterReturn?.enrollResult).toBe('success');
		expect(authJar.store.has(getPasskeyCookieName('enroll', config))).toBe(false);
	});

	it('callback clears token cookie on sub mismatch and stores encrypted token cookie on success', async () => {
		const config = makeConfig();
		const started = startPasskeyAuthorization(config, signedInUser.id, 'cognito-sub-1');
		const state = new URL(started.authorizeUrl).searchParams.get('state') ?? '';

		// 1. Sub mismatch clears pre-existing token cookie and redirects with notice=sub_mismatch
		const mismatchJar = createCookieJar({
			[getPasskeyCookieName('state', config)]: started.stateCookieValue,
			[getPasskeyCookieName('token', config)]: 'old-token-cookie'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: makeValidAccessToken(config, { sub: 'different-person-sub' })
				})
			)
		);
		await expect(
			passkeyCallbackGet({
				locals: { user: signedInUser },
				request: new Request(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c1&state=${encodeURIComponent(state)}`
				),
				cookies: mismatchJar.cookies,
				url: new URL(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c1&state=${encodeURIComponent(state)}`
				),
				setHeaders: vi.fn()
			} as unknown as Parameters<typeof passkeyCallbackGet>[0])
		).rejects.toMatchObject({
			status: 303,
			location: `${PASSKEY_PAGE_PATH}?notice=sub_mismatch`
		});
		expect(mismatchJar.store.has(getPasskeyCookieName('state', config))).toBe(false);
		expect(mismatchJar.store.has(getPasskeyCookieName('token', config))).toBe(false);

		// 2. Matching sub stores encrypted access token cookie and redirects cleanly to /account/passkey
		const startedOk = startPasskeyAuthorization(config, signedInUser.id, 'cognito-sub-1');
		const stateOk = new URL(startedOk.authorizeUrl).searchParams.get('state') ?? '';
		const okJar = createCookieJar({
			[getPasskeyCookieName('state', config)]: startedOk.stateCookieValue
		});
		const validAccessToken = makeValidAccessToken(config);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: validAccessToken,
					refresh_token: 'discarded-refresh'
				})
			)
		);
		await expect(
			passkeyCallbackGet({
				locals: { user: signedInUser },
				request: new Request(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c2&state=${encodeURIComponent(stateOk)}`
				),
				cookies: okJar.cookies,
				url: new URL(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c2&state=${encodeURIComponent(stateOk)}`
				),
				setHeaders: vi.fn()
			} as unknown as Parameters<typeof passkeyCallbackGet>[0])
		).rejects.toMatchObject({
			status: 303,
			location: PASSKEY_PAGE_PATH
		});
		const storedToken = readPasskeyTokenCookie(
			okJar.store.get(getPasskeyCookieName('token', config)),
			signedInUser.id,
			'cognito-sub-1',
			config
		);
		expect(storedToken?.accessToken).toBe(validAccessToken);

		// 3. Replaying the same callback state fails because the state cookie was already consumed
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		await expect(
			passkeyCallbackGet({
				locals: { user: signedInUser },
				request: new Request(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c2&state=${encodeURIComponent(stateOk)}`
				),
				cookies: okJar.cookies,
				url: new URL(
					`https://app.example.com${PASSKEY_CALLBACK_PATH}?code=c2&state=${encodeURIComponent(stateOk)}`
				),
				setHeaders: vi.fn()
			} as unknown as Parameters<typeof passkeyCallbackGet>[0])
		).rejects.toMatchObject({
			status: 303,
			location: `${PASSKEY_PAGE_PATH}?notice=auth_failed`
		});
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('callback rejects error parameter, missing/duplicated params, and wrong state while consuming state cookie', async () => {
		const config = makeConfig();
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		const negativeQueries = [
			'?error=access_denied&state=any',
			'?code=only-code',
			'?state=only-state',
			'?code=a&code=b&state=s',
			'?code=a&state=wrong-state'
		];

		for (const query of negativeQueries) {
			const started = startPasskeyAuthorization(config, signedInUser.id, 'cognito-sub-1');
			const jar = createCookieJar({
				[getPasskeyCookieName('state', config)]: started.stateCookieValue
			});
			await expect(
				passkeyCallbackGet({
					locals: { user: signedInUser },
					request: new Request(`https://app.example.com${PASSKEY_CALLBACK_PATH}${query}`),
					cookies: jar.cookies,
					url: new URL(`https://app.example.com${PASSKEY_CALLBACK_PATH}${query}`),
					setHeaders: vi.fn()
				} as unknown as Parameters<typeof passkeyCallbackGet>[0]),
				query
			).rejects.toMatchObject({
				status: 303,
				location: `${PASSKEY_PAGE_PATH}?notice=auth_failed`
			});
			expect(jar.store.has(getPasskeyCookieName('state', config)), query).toBe(false);
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('clears token cookie and drops back to unauthorized when ListWebAuthnCredentials returns NotAuthorizedException', async () => {
		const config = makeConfig();
		const sealed = sealPasskeyTokenCookie(
			makeValidAccessToken(config),
			Math.floor(Date.now() / 1000) + 3600,
			signedInUser.id,
			'cognito-sub-1',
			config
		);
		const jar = createCookieJar({
			[getPasskeyCookieName('token', config)]: sealed?.cookieValue ?? ''
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ __type: 'NotAuthorizedException', message: 'Expired' }), {
						status: 400
					})
			)
		);

		const result = await passkeyLoad({
			locals: { user: signedInUser },
			request: new Request('https://app.example.com/account/passkey'),
			cookies: jar.cookies,
			url: new URL('https://app.example.com/account/passkey'),
			setHeaders: vi.fn()
		} as unknown as Parameters<typeof passkeyLoad>[0]);

		expect(result).toEqual({
			authorized: false,
			credentials: [],
			enrollResult: null,
			notice: 'session_expired',
			loadError: null
		});
		expect(jar.store.has(getPasskeyCookieName('token', config))).toBe(false);
	});
});
