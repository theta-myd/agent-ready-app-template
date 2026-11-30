// Shared by e2e/mock-screens.spec.ts and its global setup.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { MockManifest } from '../src/lib/server/mock';
import { LoginPage } from './pages/login-page';
import { E2E_TEST_EMAIL, E2E_TEST_PASSWORD } from './test-account';

/** Same value as MOCK_STATE_HEADER in src/lib/server/mock.ts (the header holds the encoded state id). */
export const MOCK_STATE_HEADER = 'x-mock-state';

const appDir = path.join(import.meta.dirname, '..');

/** Session of the E2E test account, written by the global setup (kept out of test-reports/). */
export const MOCK_SESSION_FILE = path.join(appDir, '.svelte-kit/e2e/mock-screens-session.json');

/** Screenshots: `<state>--<screen>-<width>.png`. */
export const MOCK_SHOTS_DIR = path.join(appDir, 'test-reports/mock');

const manifestFile = path.join(appDir, 'src/lib/mock/screens.json');

/** `src/lib/mock/screens.json`, or `undefined` while the project has no mock screens. */
export const manifest: MockManifest | undefined = existsSync(manifestFile)
	? (JSON.parse(readFileSync(manifestFile, 'utf8')) as MockManifest)
	: undefined;

const SIGN_IN_PATH = '/api/auth/sign-in/email';

/**
 * Signs in with the E2E test account. Better Auth allows 3 sign-ins per 10 seconds by default, and the
 * smoke tests sign in too, so a retried test or a new worker can hit the limit: on 429, wait as long as
 * the response asks and try once more.
 */
export async function signIn(page: Page): Promise<void> {
	const loginPage = new LoginPage(page);
	for (let attempt = 1; ; attempt++) {
		await loginPage.goto();
		const response = page.waitForResponse((r) => new URL(r.url()).pathname === SIGN_IN_PATH);
		await loginPage.signInWithEmail(E2E_TEST_EMAIL, E2E_TEST_PASSWORD);
		const result = await response;
		if (result.status() !== 429 || attempt === 2) break;
		const retryAfter = Number(result.headers()['x-retry-after']) || 10;
		await page.waitForTimeout(Math.min(retryAfter + 1, 15) * 1000);
	}
	await expect(page).not.toHaveURL(/\/login$/);
}
