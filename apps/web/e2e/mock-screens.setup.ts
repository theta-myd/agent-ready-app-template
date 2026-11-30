// Global setup for `bun run test:mock` (see playwright.config.ts): signs in once with the E2E test account
// and saves the session for screens that need one, then clears earlier screenshots so that renamed or
// removed states do not leave stale images behind.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium, type FullConfig } from '@playwright/test';
import { MOCK_SESSION_FILE, MOCK_SHOTS_DIR, signIn } from './mock-screens.shared';

export default async function globalSetup(config: FullConfig): Promise<void> {
	const baseURL = config.projects[0]?.use.baseURL;
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({ baseURL });
		await signIn(page);
		mkdirSync(path.dirname(MOCK_SESSION_FILE), { recursive: true });
		await page.context().storageState({ path: MOCK_SESSION_FILE });
	} finally {
		await browser.close();
	}
	// Only after sign-in worked, so a run that cannot capture anything keeps the previous screenshots.
	rmSync(MOCK_SHOTS_DIR, { recursive: true, force: true });
}
