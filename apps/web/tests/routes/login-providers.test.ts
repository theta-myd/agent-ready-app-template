import { describe, expect, it } from 'vitest';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { getLoginProviderState } from '../../src/routes/login/providers.js';

describe('getLoginProviderState', () => {
	it('shows only Cognito when only Cognito is configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: true,
			microsoftConfigured: false,
			googleOAuthConfigured: false,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual(['cognito']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
		expect(state.description).toContain('Cognito');
	});

	it('shows only Microsoft when only Microsoft Entra ID is configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			microsoftConfigured: true,
			googleOAuthConfigured: false,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual(['microsoft']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
		expect(state.description).toContain('Microsoft');
	});

	it('shows only Google when only Google OAuth is configured', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			microsoftConfigured: false,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: false
		});
		expect(state.providers).toEqual(['google']);
		expect(state.hasSocialProvider).toBe(true);
		expect(state.showSetupNotice).toBe(false);
		expect(state.showE2eSeparator).toBe(false);
		expect(state.description).toContain('Google');
	});

	it('shows multiple providers with shared description when combined', () => {
		const cognitoAndGoogle = getLoginProviderState({
			cognitoConfigured: true,
			microsoftConfigured: false,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: true
		});
		expect(cognitoAndGoogle.providers).toEqual(['cognito', 'google']);
		expect(cognitoAndGoogle.hasSocialProvider).toBe(true);
		expect(cognitoAndGoogle.showSetupNotice).toBe(false);
		expect(cognitoAndGoogle.showE2eSeparator).toBe(true);

		const microsoftAndGoogle = getLoginProviderState({
			cognitoConfigured: false,
			microsoftConfigured: true,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: false
		});
		expect(microsoftAndGoogle.providers).toEqual(['microsoft', 'google']);
		expect(microsoftAndGoogle.description).toBe('Sign in with your authorized account');

		const allThree = getLoginProviderState({
			cognitoConfigured: true,
			microsoftConfigured: true,
			googleOAuthConfigured: true,
			enableE2ePasswordAuth: false
		});
		expect(allThree.providers).toEqual(['cognito', 'microsoft', 'google']);
		expect(allThree.description).toBe('Sign in with your authorized account');
	});

	it('shows setup notice when neither social provider nor E2E auth is enabled', () => {
		const state = getLoginProviderState({
			cognitoConfigured: false,
			microsoftConfigured: false,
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
			microsoftConfigured: false,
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
		const googleResponse = await paraglideMiddleware(request, () => {
			const state = getLoginProviderState({
				cognitoConfigured: false,
				microsoftConfigured: false,
				googleOAuthConfigured: true,
				enableE2ePasswordAuth: false
			});
			return new Response(state.description);
		});
		expect(await googleResponse.text()).toContain('Google アカウント');

		const microsoftResponse = await paraglideMiddleware(request, () => {
			const state = getLoginProviderState({
				cognitoConfigured: false,
				microsoftConfigured: true,
				googleOAuthConfigured: false,
				enableE2ePasswordAuth: false
			});
			return new Response(state.description);
		});
		expect(await microsoftResponse.text()).toContain('Microsoft アカウント');
	});
});
