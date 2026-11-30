import { expect, test } from '@playwright/test';
import { AppShellPage } from './pages/app-shell-page';
import { LoginPage } from './pages/login-page';
import { E2E_TEST_EMAIL, E2E_TEST_PASSWORD } from './test-account';

// On phone widths the sidebar is a sheet over the page. It must not stay open over the page the
// user asked for.
test.describe('mobile sidebar sheet', () => {
	test.use({ viewport: { width: 375, height: 800 } });

	test.beforeEach(async ({ page }) => {
		const loginPage = new LoginPage(page);
		await loginPage.goto();
		await loginPage.signInWithEmail(E2E_TEST_EMAIL, E2E_TEST_PASSWORD);
		await expect(page).toHaveURL(/\/$/);
	});

	test('closes after selecting a page link', async ({ page }) => {
		const appShell = new AppShellPage(page);

		await appShell.openMobileSidebar();
		await expect(appShell.mobileSidebar).toBeVisible();
		await appShell.mobileSidebar.locator('a[href="/todos"]').click();

		await expect(page).toHaveURL(/\/todos$/);
		await expect(appShell.mobileSidebar).toBeHidden();
	});

	test('closes after selecting a same-page anchor, also when it is selected again', async ({
		page
	}) => {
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
	});

	test('closes after navigating from the user menu', async ({ page }) => {
		const appShell = new AppShellPage(page);

		await appShell.openMobileSidebar();
		await expect(appShell.mobileSidebar).toBeVisible();
		await appShell.navigateToLicenses();

		await expect(page).toHaveURL(/\/licenses$/);
		await expect(appShell.mobileSidebar).toBeHidden();
	});
});
