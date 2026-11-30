import { beforeEach, describe, expect, it, vi } from 'vitest';

const getServerConfigMock = vi.hoisted(() =>
	vi.fn(() => ({
		architectureVariant: 'light' as 'light' | 'standard',
		apiConfigured: false,
		enableE2ePasswordAuth: true,
		googleOAuthConfigured: false,
		cognitoConfigured: false,
		microsoftConfigured: false
	}))
);

const resolveOptionalActiveTenantMock = vi.hoisted(() => vi.fn());
const getLightDatastoreStatusMock = vi.hoisted(() =>
	vi.fn(() => ({
		provider: 'firestore' as 'firestore' | 'dsql',
		mode: 'emulator' as const,
		projectId: 'agent-ready-app-local',
		emulatorHost: 'localhost:8080'
	}))
);

vi.mock('#lib/server/env.js', () => ({
	getServerConfig: getServerConfigMock
}));

vi.mock('#lib/server/backend.js', () => ({
	getLightDatastoreStatus: getLightDatastoreStatusMock,
	resolveOptionalActiveTenant: resolveOptionalActiveTenantMock
}));

import { load as layoutLoad } from '../../src/routes/(app)/+layout.server.js';
import { load as loginLoad } from '../../src/routes/login/+page.server.js';
import { load as unauthorizedLoad } from '../../src/routes/unauthorized/+page.server.js';

function loginEvent(search = ''): Parameters<typeof loginLoad>[0] {
	return { url: new URL(`http://localhost/login${search}`) } as Parameters<typeof loginLoad>[0];
}

describe('route server load guards', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getServerConfigMock.mockReturnValue({
			architectureVariant: 'light',
			apiConfigured: false,
			enableE2ePasswordAuth: true,
			googleOAuthConfigured: false,
			cognitoConfigured: false,
			microsoftConfigured: false
		});
		resolveOptionalActiveTenantMock.mockResolvedValue(null);
		getLightDatastoreStatusMock.mockReturnValue({
			provider: 'firestore',
			mode: 'emulator',
			projectId: 'agent-ready-app-local',
			emulatorHost: 'localhost:8080'
		});
	});

	it('login load exposes E2E, Google OAuth, Cognito, and Microsoft flags', () => {
		expect(loginLoad(loginEvent())).toEqual({
			callbackError: null,
			enableE2ePasswordAuth: true,
			googleOAuthConfigured: false,
			cognitoConfigured: false,
			microsoftConfigured: false
		});

		getServerConfigMock.mockReturnValue({
			architectureVariant: 'light',
			apiConfigured: false,
			enableE2ePasswordAuth: false,
			googleOAuthConfigured: true,
			cognitoConfigured: true,
			microsoftConfigured: true
		});
		expect(loginLoad(loginEvent())).toEqual({
			callbackError: null,
			enableE2ePasswordAuth: false,
			googleOAuthConfigured: true,
			cognitoConfigured: true,
			microsoftConfigured: true
		});
	});

	it('login load reduces the callback error query parameter to a known code', () => {
		expect(loginLoad(loginEvent('?error=account_not_linked'))).toMatchObject({
			callbackError: 'account_not_linked'
		});
		// Any other value becomes `unknown`; the raw value never reaches the page data.
		for (const query of [
			'?error=unable_to_link_account',
			'?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E',
			'?error=other',
			'?error=ACCOUNT_NOT_LINKED'
		]) {
			expect(loginLoad(loginEvent(query))).toMatchObject({ callbackError: 'unknown' });
		}
		expect(loginLoad(loginEvent('?error='))).toMatchObject({ callbackError: null });
		expect(loginLoad(loginEvent('?error_description=account_not_linked'))).toMatchObject({
			callbackError: null
		});
	});

	it('(app) layout load redirects unauthenticated requests and passes user in Light mode', async () => {
		await expect(
			layoutLoad({ locals: { user: null } } as unknown as Parameters<typeof layoutLoad>[0])
		).rejects.toMatchObject({ status: 302, location: '/login' });

		const user = { id: 'u1', email: 'dev@example.com', name: 'Dev' };
		await expect(
			layoutLoad({ locals: { user } } as unknown as Parameters<typeof layoutLoad>[0])
		).resolves.toEqual({
			user,
			architectureVariant: 'light',
			lightDatastoreProvider: 'firestore',
			activeTenant: null
		});
	});

	it('(app) layout load resolves active tenant in Standard mode via backend facade', async () => {
		getServerConfigMock.mockReturnValue({
			architectureVariant: 'standard',
			apiConfigured: true,
			enableE2ePasswordAuth: false,
			googleOAuthConfigured: true,
			cognitoConfigured: false,
			microsoftConfigured: false
		});
		const tenant = {
			id: 't-1',
			name: 'Personal',
			slug: 'personal-u1',
			role: 'owner' as const,
			isPersonal: true,
			createdAt: '2026-01-01T00:00:00.000Z'
		};
		resolveOptionalActiveTenantMock.mockResolvedValueOnce(tenant);

		const user = { id: 'u1', email: 'dev@example.com', name: 'Dev' };
		const cookies = { get: vi.fn(() => 't-1') };
		await expect(
			layoutLoad({ locals: { user }, cookies } as unknown as Parameters<typeof layoutLoad>[0])
		).resolves.toEqual({
			user,
			architectureVariant: 'standard',
			lightDatastoreProvider: 'firestore',
			activeTenant: tenant
		});
	});

	it('unauthorized load returns email or null', () => {
		expect(
			unauthorizedLoad({ locals: { user: null } } as unknown as Parameters<
				typeof unauthorizedLoad
			>[0])
		).toEqual({ email: null });

		expect(
			unauthorizedLoad({
				locals: { user: { email: 'blocked@example.com' } }
			} as unknown as Parameters<typeof unauthorizedLoad>[0])
		).toEqual({ email: 'blocked@example.com' });
	});
});
