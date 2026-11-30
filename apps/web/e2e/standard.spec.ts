import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { AppShellPage } from './pages/app-shell-page';
import { LoginPage } from './pages/login-page';
import { E2E_TEST_EMAIL, E2E_TEST_PASSWORD } from './test-account';

// Matches the fixed test-only second account seeded by playwright.config.ts in Standard mode.
const E2E_TEST_EMAIL_2 = 'e2e-2@example.com';
const E2E_TEST_PASSWORD_2 = 'e2e-local-password-5678';
const SIGN_IN_PATH = '/api/auth/sign-in/email';

/**
 * Signs in via `/login` with retry on Better Auth's default email sign-in rate limit (3 per 10s),
 * since `mock-screens.spec.ts` and `smoke.spec.ts` also sign in against the same server.
 */
async function signInWithRetry(page: Page, email: string, password: string): Promise<void> {
	const loginPage = new LoginPage(page);
	for (let attempt = 1; ; attempt++) {
		await loginPage.goto();
		await page.waitForLoadState('networkidle');
		const responsePromise = page.waitForResponse((r) => new URL(r.url()).pathname === SIGN_IN_PATH);
		await loginPage.signInWithEmail(email, password);
		const response = await responsePromise;
		if (response.status() !== 429 || attempt === 3) {
			break;
		}
		const retryAfter = Number(response.headers()['x-retry-after']) || 10;
		await page.waitForTimeout(Math.min(retryAfter + 1, 15) * 1000);
	}
	await expect(page).toHaveURL(/\/$/);
}

// Same switch as playwright.config.ts: only an explicit STANDARD_E2E_REQUIRED=true run starts the server
// against the PostgreSQL `auth` schema and the Rust API, so `.env` alone never enables this suite.
const STANDARD_E2E_REQUIRED = process.env.STANDARD_E2E_REQUIRED === 'true';

test.describe('Standard architecture full-stack E2E (BFF + Rust API + PostgreSQL)', () => {
	test.skip(
		!STANDARD_E2E_REQUIRED,
		'Runs only with STANDARD_E2E_REQUIRED=true (Standard stack: AUTH_DATABASE_URL, API_BASE_URL and INTERNAL_API_JWT_SECRET set, PostgreSQL and the Rust API running)'
	);

	test('GET /api/health reports Standard architecture with configured API and Auth DB', async ({
		request
	}) => {
		const response = await request.get('/api/health');
		expect(response.status()).toBe(200);
		expect(response.headers()['x-content-type-options']).toBe('nosniff');
		expect(response.headers()['x-frame-options']).toBe('DENY');
		expect(response.headers()['cache-control']).toBe('no-store');

		const body = (await response.json()) as Record<string, unknown>;
		expect(body).toEqual({
			status: 'ok',
			architecture: 'standard',
			api: 'configured',
			authDb: 'configured'
		});
	});

	test('persists TODO CRUD across reloads and isolates tenants via PostgreSQL RLS', async ({
		page
	}) => {
		// Allow enough budget for rate-limit retries across 3 sequential sign-ins.
		test.setTimeout(90_000);

		const appShell = new AppShellPage(page);
		const runId = randomUUID().slice(0, 8);
		const userATodoTitle = `Standard E2E User A task ${runId}`;
		const userBTodoTitle = `Standard E2E User B task ${runId}`;

		const createInput = page.locator('form[action="?/create"] input[name="title"]');
		const createSubmit = page.locator('form[action="?/create"] button[type="submit"]');

		// 1. Sign in as User A, create a todo via BFF -> internal JWT -> Rust API -> PostgreSQL RLS,
		//    and verify it persists across a full page reload.
		await signInWithRetry(page, E2E_TEST_EMAIL, E2E_TEST_PASSWORD);
		await page.goto('/todos');
		await expect(page.getByText('connect-rpc / postgres-rls')).toBeVisible();
		await expect(page.getByText('Connect RPC API connection issue')).toBeHidden();

		await createInput.fill(userATodoTitle);
		await createSubmit.click();
		const userARow = page.locator('li', { hasText: userATodoTitle });
		await expect(userARow).toBeVisible();

		await page.reload();
		await expect(page.locator('li', { hasText: userATodoTitle })).toBeVisible();

		// 2. Sign out User A, sign in as User B (separate personal tenant), verify User A's todo is
		//    hidden by PostgreSQL RLS, then create and delete User B's own todo.
		await appShell.signOut('Local E2E User');
		await expect(page).toHaveURL(/\/login$/);

		await signInWithRetry(page, E2E_TEST_EMAIL_2, E2E_TEST_PASSWORD_2);
		await page.goto('/todos');
		await expect(page.getByText('connect-rpc / postgres-rls')).toBeVisible();
		await expect(page.getByText('Connect RPC API connection issue')).toBeHidden();
		await expect(page.locator('li', { hasText: userATodoTitle })).toHaveCount(0);

		await createInput.fill(userBTodoTitle);
		await createSubmit.click();
		const userBRow = page.locator('li', { hasText: userBTodoTitle });
		await expect(userBRow).toBeVisible();

		await page.reload();
		await expect(page.locator('li', { hasText: userBTodoTitle })).toBeVisible();
		await expect(page.locator('li', { hasText: userATodoTitle })).toHaveCount(0);

		await page
			.locator('li', { hasText: userBTodoTitle })
			.getByRole('button', { name: 'Delete task' })
			.click();
		await expect(page.locator('li', { hasText: userBTodoTitle })).toHaveCount(0);

		await page.reload();
		await expect(page.locator('li', { hasText: userBTodoTitle })).toHaveCount(0);

		// 3. Sign out User B, sign back in as User A, confirm User A's todo survived untouched,
		//    then delete it and confirm deletion persists across reload.
		await appShell.signOut('Local E2E User 2');
		await expect(page).toHaveURL(/\/login$/);

		await signInWithRetry(page, E2E_TEST_EMAIL, E2E_TEST_PASSWORD);
		await page.goto('/todos');
		await expect(page.locator('li', { hasText: userATodoTitle })).toBeVisible();
		await expect(page.locator('li', { hasText: userBTodoTitle })).toHaveCount(0);

		await page
			.locator('li', { hasText: userATodoTitle })
			.getByRole('button', { name: 'Delete task' })
			.click();
		await expect(page.locator('li', { hasText: userATodoTitle })).toHaveCount(0);

		await page.reload();
		await expect(page.locator('li', { hasText: userATodoTitle })).toHaveCount(0);
	});
});
