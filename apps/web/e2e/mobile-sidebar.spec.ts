import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { signIn } from './mock-screens.shared';
import { AppShellPage } from './pages/app-shell-page';

const MOBILE_VIEWPORT = { width: 375, height: 800 };

// On phone widths the sidebar is a sheet over the page. It must not stay open over the page the
// user asked for.
test.describe('mobile sidebar sheet', () => {
	// Sign in once for the group so the suite stays within Better Auth's sign-in rate limit (3 per
	// 10 seconds by default).
	let session: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		session = await browser.newContext({ viewport: MOBILE_VIEWPORT });
		const page = await session.newPage();
		try {
			await signIn(page);
			await expect(page).toHaveURL(/\/$/);
		} finally {
			await page.close();
		}
	});

	test.afterAll(async () => {
		await session?.close();
	});

	test('closes after selecting a page link', async () => {
		const page = await session.newPage();
		try {
			await page.goto('/');
			const appShell = new AppShellPage(page);

			await appShell.openMobileSidebar();
			await expect(appShell.mobileSidebar).toBeVisible();
			await appShell.mobileSidebar.locator('a[href="/todos"]').click();

			await expect(page).toHaveURL(/\/todos$/);
			await expect(appShell.mobileSidebar).toBeHidden();
		} finally {
			await page.close();
		}
	});

	test('closes after selecting a same-page anchor, also when it is selected again', async () => {
		const page = await session.newPage();
		try {
			await page.goto('/');
			const appShell = new AppShellPage(page);
			const anchor = appShell.mobileSidebar.locator('a[href^="#"]:visible').first();

			// The second round selects the anchor the URL already points at: nothing navigates.
			for (const round of ['first', 'repeated']) {
				await appShell.openMobileSidebar();
				await expect(appShell.mobileSidebar, round).toBeVisible();
				await anchor.click();

				await expect(page, round).toHaveURL(/\/#[\w-]+$/);
				await expect(appShell.mobileSidebar, round).toBeHidden();
			}
		} finally {
			await page.close();
		}
	});

	test('closes after navigating from the user menu', async () => {
		const page = await session.newPage();
		try {
			await page.goto('/');
			const appShell = new AppShellPage(page);

			await appShell.openMobileSidebar();
			await expect(appShell.mobileSidebar).toBeVisible();
			await appShell.navigateToLicenses();

			await expect(page).toHaveURL(/\/licenses$/);
			await expect(appShell.mobileSidebar).toBeHidden();
		} finally {
			await page.close();
		}
	});

	test('stays open on a modified click that opens a link in a new tab', async () => {
		const page = await session.newPage();
		let newTab: Page | undefined;
		try {
			await page.goto('/');
			const appShell = new AppShellPage(page);

			await appShell.openMobileSidebar();
			await expect(appShell.mobileSidebar).toBeVisible();
			const opened = session.waitForEvent('page');
			await appShell.mobileSidebar.locator('a[href="/todos"]').click({
				modifiers: ['ControlOrMeta']
			});
			newTab = await opened;
			await expect(newTab).toHaveURL(/\/todos$/);

			// The new tab has loaded, so a close would have started by now. A closing sheet is still
			// visible while it animates out, but it reports `data-state="closed"` at once.
			await expect(page).toHaveURL(/\/$/);
			await expect(appShell.mobileSidebar).toHaveAttribute('data-state', 'open');
		} finally {
			await newTab?.close();
			await page.close();
		}
	});
});
