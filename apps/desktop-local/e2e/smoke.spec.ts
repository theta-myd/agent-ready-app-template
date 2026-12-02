import { expect, test } from '@playwright/test';

test.describe('desktop-local mocked IPC smoke tests', () => {
	test('signs in, manages todos with export/import, toggles theme & language, and views licenses', async ({
		page
	}) => {
		const consoleErrors: string[] = [];
		const externalRequests: string[] = [];
		page.on('console', (msg) => {
			if (msg.type() === 'error') consoleErrors.push(msg.text());
		});
		page.on('request', (req) => {
			const url = new URL(req.url());
			if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
				externalRequests.push(req.url());
			}
		});

		await page.goto('/');
		await expect(page).toHaveURL(/\/login$/);

		// Dev hint autofill & sign-in
		await page.getByRole('button', { name: 'Fill test credentials' }).click();
		await page.getByRole('button', { name: 'Sign in' }).click();

		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole('heading', { name: /Welcome back, Demo User/ })).toBeVisible();

		// Navigate to Todos and perform CRUD + Export/Import
		await page.getByRole('link', { name: 'Open Todos & JSON Export/Import' }).click();
		await expect(page).toHaveURL(/\/todos$/);

		await page.getByPlaceholder('Add a new task…').fill('Verify standalone binary');
		await page.getByRole('button', { name: 'Add task' }).click();
		await expect(page.getByText('Verify standalone binary')).toBeVisible();

		await page.getByRole('button', { name: 'Export JSON' }).click();
		await expect(page.getByText(/Exported 1 task/)).toBeVisible();

		await page.getByRole('button', { name: 'Import JSON' }).click();
		await expect(page.getByText(/Imported 1 task/)).toBeVisible();

		// Navigate to External API (Pets) and perform status filter + CRUD against mocked IPC
		await page.getByRole('link', { name: 'External API (Pets)' }).click();
		await expect(page).toHaveURL(/\/pets$/);
		await expect(page.getByText('Mochi')).toBeVisible();

		await page.getByPlaceholder('Add a pet name…').fill('Hana');
		await page.getByRole('button', { name: 'Add pet' }).click();
		await expect(page.getByText('Hana', { exact: true })).toBeVisible();

		await page.getByRole('button', { name: 'Edit Hana' }).click();
		await page.locator('li form input').fill('Hana Updated');
		await page.locator('li form select').selectOption('pending');
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText(/Updated pet "Hana Updated"/)).toBeVisible();

		await page.getByRole('button', { name: 'Pending', exact: true }).click();
		await expect(page.getByText('Hana Updated', { exact: true })).toBeVisible();

		await page.getByRole('button', { name: 'Delete Hana Updated' }).click();
		await expect(page.getByText(/Deleted pet "Hana Updated"/)).toBeVisible();

		// Navigate to Account and change password
		await page.getByRole('link', { name: 'Account' }).click();
		await expect(page).toHaveURL(/\/account$/);
		await page.getByLabel('Current password').fill('demo-local-password');
		await page.getByLabel('New password').fill('updated-local-password');
		await page.getByRole('button', { name: 'Update password' }).click();
		await expect(page.getByText('Password updated successfully.')).toBeVisible();

		// Navigate to Licenses
		await page.getByRole('link', { name: 'Third-Party Licenses' }).click();
		await expect(page).toHaveURL(/\/licenses$/);
		await expect(page.getByText('svelte', { exact: true }).first()).toBeVisible();

		// Sign out and test theme & language controls on /login
		await page.getByRole('button', { name: /Demo User/ }).click();
		await page.getByRole('menuitem', { name: 'Sign out' }).click();
		await expect(page).toHaveURL(/\/login$/);

		// Toggle dark theme and confirm both `.dark` class and `<meta name="color-scheme">`
		await page.getByRole('button', { name: 'Toggle theme' }).click();
		await page.getByRole('menuitem', { name: 'Dark' }).click();
		await expect(page.locator('html')).toHaveClass(/dark/);
		await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');

		// Switch language to Japanese
		await page.getByRole('button', { name: 'Switch language' }).click();
		await page.getByRole('menuitem', { name: '日本語' }).click();
		await expect(page.getByRole('button', { name: 'サインイン' })).toBeVisible();

		expect(consoleErrors).toEqual([]);
		expect(externalRequests).toEqual([]);
	});

	test('supports First-Time Setup flow when no users exist', async ({ page }) => {
		await page.goto('/login?mockSetup=1');
		await expect(page.getByText('Create initial account')).toBeVisible();

		await page.getByLabel('Email').fill('owner@acme.test');
		await page.getByLabel('Display name').fill('Owner User');
		await page.getByLabel('New password').fill('initial-secret-123');
		await page.getByRole('button', { name: 'Create account & sign in' }).click();

		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole('heading', { name: /Welcome back, Owner User/ })).toBeVisible();
	});
});
