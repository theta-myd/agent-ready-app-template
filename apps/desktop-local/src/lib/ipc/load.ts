import { redirect } from '@sveltejs/kit';
import { authStore } from '#lib/state/auth.svelte.js';
import { isAppError } from './types.js';

/**
 * Runs a `+page.ts` data loader and redirects to `/login` when an authenticated IPC command rejects
 * with `UNAUTHORIZED`.
 *
 * Universal `+page.ts` loads run before `(app)/+layout.svelte` checks the session, so opening an
 * authenticated route while signed out would otherwise render `+error.svelte`. Wrap only the real
 * loader and keep the `__MOCK_SCREENS__` guard at the call site so production builds still drop
 * mock fixtures:
 *
 * `(__MOCK_SCREENS__ ? mockState(states, event) : undefined) ?? (await withAuthRedirect(() => loadOrders()))`
 */
export async function withAuthRedirect<T>(loader: () => Promise<T>): Promise<T> {
	try {
		return await loader();
	} catch (err) {
		if (isAppError(err, 'UNAUTHORIZED')) {
			if (authStore.initialized && authStore.state === 'authenticated') {
				await authStore.refresh();
			}
			redirect(307, '/login');
		}
		throw err;
	}
}
