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

/**
 * Signs in with the E2E test account (`LoginPage.signInWithEmail` handles Better Auth's 429
 * rate-limit window with a single retry).
 */
export async function signIn(page: Page): Promise<void> {
	const loginPage = new LoginPage(page);
	await loginPage.goto();
	await loginPage.signInWithEmail(E2E_TEST_EMAIL, E2E_TEST_PASSWORD);
	await expect(page).not.toHaveURL(/\/login$/);
}
