import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedServerConfig } from '#lib/server/env.js';

const { getServerConfigMock, getAuthMock, listUserAccountsMock, signOutMock } = vi.hoisted(() => ({
	getServerConfigMock: vi.fn<() => ResolvedServerConfig>(),
	getAuthMock: vi.fn(),
	listUserAccountsMock: vi.fn(),
	signOutMock: vi.fn()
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
		getAuth: getAuthMock
	};
});

import { POST } from '../../src/routes/logout/+server.js';

function makeConfig(overrides: Partial<ResolvedServerConfig> = {}): ResolvedServerConfig {
	return {
		architectureVariant: 'standard',
		appUrl: 'https://app.example.com',
		betterAuthUrl: 'https://app.example.com',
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

const VALID_COGNITO = {
	cognitoClientId: 'cognito-client-id-123',
	cognitoClientSecret: 'cognito-client-secret-456',
	cognitoDomain: 'my-app.auth.ap-northeast-1.amazoncognito.com',
	cognitoRegion: 'ap-northeast-1',
	cognitoUserPoolId: 'ap-northeast-1_PoolId123',
	cognitoConfigured: true
};

function makeSignOutResponse(cookies: string[]): Response {
	const headers = new Headers();
	for (const cookie of cookies) {
		headers.append('set-cookie', cookie);
	}
	return new Response(JSON.stringify({ success: true }), { status: 200, headers });
}

function makeEvent(
	headers: HeadersInit = { cookie: 'better-auth.session_token=tok' },
	locals: Partial<App.Locals> = {}
) {
	return {
		request: new Request('https://evil.example.test/logout', { method: 'POST', headers }),
		locals: {
			user: { id: 'user-1', email: 'user@example.com', name: 'User', emailVerified: true },
			session: { id: 'sess-1' },
			authMode: 'postgres-db',
			isAuthorized: true,
			...locals
		}
	} as unknown as Parameters<typeof POST>[0];
}

describe('POST /logout', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue(makeConfig());
		getAuthMock.mockResolvedValue({
			api: {
				listUserAccounts: listUserAccountsMock,
				signOut: signOutMock
			}
		});
		listUserAccountsMock.mockResolvedValue([]);
		signOutMock.mockResolvedValue(
			makeSignOutResponse([
				'better-auth.session_token=; Max-Age=0; Path=/',
				'better-auth.session_data=; Max-Age=0; Path=/'
			])
		);
	});

	it('redirects Cognito users to Cognito /logout built from server config and clears session cookies', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		listUserAccountsMock.mockResolvedValue([{ providerId: 'cognito', accountId: 'sub-1' }]);

		const response = await POST(
			makeEvent({
				cookie: 'better-auth.session_token=tok',
				host: 'attacker.invalid',
				'x-forwarded-host': 'attacker.invalid'
			})
		);

		expect(response.status).toBe(303);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.getSetCookie()).toEqual([
			'better-auth.session_token=; Max-Age=0; Path=/',
			'better-auth.session_data=; Max-Age=0; Path=/',
			'__Secure-arat_passkey_state=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
			'__Secure-arat_passkey_token=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
			'__Secure-arat_passkey_enroll=; Path=/account/passkey; Max-Age=0; HttpOnly; SameSite=Lax; Secure'
		]);

		const location = response.headers.get('location');
		expect(location).toBeTruthy();
		const logoutUrl = new URL(location as string);
		expect(logoutUrl.origin).toBe('https://my-app.auth.ap-northeast-1.amazoncognito.com');
		expect(logoutUrl.pathname).toBe('/logout');
		expect(logoutUrl.searchParams.get('client_id')).toBe('cognito-client-id-123');
		// logout_uri must come from config.appUrl, never from request URL or Host headers
		expect(logoutUrl.searchParams.get('logout_uri')).toBe('https://app.example.com/login');

		expect(listUserAccountsMock).toHaveBeenCalledTimes(1);
		expect(signOutMock).toHaveBeenCalledTimes(1);
		expect(listUserAccountsMock.mock.invocationCallOrder[0]).toBeLessThan(
			signOutMock.mock.invocationCallOrder[0]
		);
	});

	it('redirects Google, Microsoft, and E2E password users to /login even when Cognito is configured', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));

		for (const providerId of ['google', 'microsoft', 'credential']) {
			listUserAccountsMock.mockResolvedValueOnce([{ providerId, accountId: 'acc-1' }]);
			const response = await POST(makeEvent());
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toBe('/login');
			expect(response.headers.getSetCookie()).toHaveLength(5);
		}
	});

	it('skips account lookup and redirects to /login when Cognito is not configured', async () => {
		getServerConfigMock.mockReturnValue(makeConfig({ cognitoConfigured: false }));

		const response = await POST(makeEvent());
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/login');
		expect(listUserAccountsMock).not.toHaveBeenCalled();
		expect(signOutMock).toHaveBeenCalledTimes(1);
	});

	it('falls back to /login cleanly when unauthenticated or account lookup fails', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		listUserAccountsMock.mockRejectedValueOnce(new Error('UNAUTHORIZED'));

		const response = await POST(makeEvent({}, { user: null, session: null, isAuthorized: false }));
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/login');
		expect(signOutMock).toHaveBeenCalledTimes(1);
	});

	it('redirects unauthorized Cognito users signing out from /unauthorized to Cognito /logout', async () => {
		getServerConfigMock.mockReturnValue(makeConfig(VALID_COGNITO));
		listUserAccountsMock.mockResolvedValue([{ providerId: 'cognito', accountId: 'sub-unauth' }]);

		const response = await POST(makeEvent(undefined, { isAuthorized: false }));
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe(
			'https://my-app.auth.ap-northeast-1.amazoncognito.com/logout?client_id=cognito-client-id-123&logout_uri=https%3A%2F%2Fapp.example.com%2Flogin'
		);
	});
});
