import { isRedirect } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withAuthRedirect } from '../src/lib/ipc/load.js';
import { isAppError } from '../src/lib/ipc/types.js';
import { authStore } from '../src/lib/state/auth.svelte.js';

afterEach(() => {
	vi.restoreAllMocks();
	authStore.initialized = false;
	authStore.state = 'unauthenticated';
	authStore.user = null;
	authStore.devHint = null;
});

describe('isAppError', () => {
	it('matches AppErrorPayload shapes and optional error codes', () => {
		const err = { code: 'UNAUTHORIZED', message: 'Authentication required' };
		expect(isAppError(err)).toBe(true);
		expect(isAppError(err, 'UNAUTHORIZED')).toBe(true);
		expect(isAppError(err, 'NOT_FOUND')).toBe(false);
	});

	it('rejects non-payload errors', () => {
		expect(isAppError(null)).toBe(false);
		expect(isAppError(undefined)).toBe(false);
		expect(isAppError('UNAUTHORIZED')).toBe(false);
		expect(isAppError(new Error('boom'))).toBe(false);
		expect(isAppError({ code: 'UNAUTHORIZED' })).toBe(false);
		expect(isAppError({ code: 401, message: 'nope' })).toBe(false);
	});
});

describe('withAuthRedirect', () => {
	it('returns the loaded data when the loader succeeds', async () => {
		await expect(withAuthRedirect(async () => ({ items: [1, 2] }))).resolves.toEqual({
			items: [1, 2]
		});
	});

	it('redirects to /login on UNAUTHORIZED when authStore is not initialized', async () => {
		const refreshSpy = vi.spyOn(authStore, 'refresh');
		await expect(
			withAuthRedirect(async () => {
				throw { code: 'UNAUTHORIZED', message: 'Sign in first' };
			})
		).rejects.toSatisfy(
			(err) => isRedirect(err) && err.status === 307 && err.location === '/login'
		);
		expect(refreshSpy).not.toHaveBeenCalled();
	});

	it('refreshes stale authenticated authStore before redirecting to /login', async () => {
		authStore.initialized = true;
		authStore.state = 'authenticated';
		authStore.user = {
			id: 'u1',
			email: 'demo@example.com',
			displayName: 'Demo User',
			role: 'user'
		};
		const refreshSpy = vi.spyOn(authStore, 'refresh').mockImplementation(async () => {
			authStore.state = 'unauthenticated';
			authStore.user = null;
		});

		await expect(
			withAuthRedirect(async () => {
				throw { code: 'UNAUTHORIZED', message: 'Session ended' };
			})
		).rejects.toSatisfy(
			(err) => isRedirect(err) && err.status === 307 && err.location === '/login'
		);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
		expect(authStore.state).toBe('unauthenticated');
	});

	it('rethrows other AppErrorPayload codes and unexpected errors', async () => {
		const notFound = { code: 'NOT_FOUND', message: 'Order not found' };
		await expect(
			withAuthRedirect(async () => {
				throw notFound;
			})
		).rejects.toBe(notFound);

		const boom = new Error('boom');
		await expect(
			withAuthRedirect(async () => {
				throw boom;
			})
		).rejects.toBe(boom);
	});
});
