import { describe, expect, it } from 'vitest';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { getLoginProviderState } from '../../src/routes/login/providers.js';

describe('getLoginProviderState', () => {
	it('shows only Cognito when only Cognito is configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: true,
			googleOAuthConfigured: false,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual(['cognito']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
		expect(state.description).toContain('Cognito');
	});

	it('shows only Google when only Google OAuth is configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual(['google']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
		expect(state.description).toContain('Google');
	});

	it('shows both Cognito and Google when both are configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: true,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: true
		});
		expect(state.providers).toEqual(['cognito', 'google']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(true);
	});

	it('shows setup notice when neither social provider nor E2E auth is enabled', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			googleOAuthConfigured: false,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual([]);
		expect(state.hasSocialProvider).toBe(false);
		expect(state.showSetupNotice).toBe(true);
		expect(state.showE2eSeparator).toBe(false);
	});

	it('hides setup notice and separator when only E2E password auth is enabled', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			googleOAuthConfigured: false,
			enableE2ePasswordAuth: true
		});
		expect(state.providers).toEqual([]);
		expect(state.hasSocialProvider).toBe(false);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
	});

	it('localizes descriptions to Japanese when request locale is ja', async () => {
		const request = new Request('http://localhost:5173/login', {
			headers: { cookie: 'PARAGLIDE_LOCALE=ja' }
		});
		const response = await paraglideMiddleware(request, () => {
			const state = getLoginProviderState({
				cognitoConfigured: false,
				googleOAuthConfigured: true,
				enableE2ePasswordAuth: false
			});
			return new Response(state.description);
		});
		expect(await response.text()).toContain('Google アカウント');
	});
});
