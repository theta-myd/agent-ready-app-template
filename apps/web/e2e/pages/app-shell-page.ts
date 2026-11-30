import type { Locator, Page } from '@playwright/test';
import type { LanguageOption, ThemeOption } from './login-page';

export class AppShellPage {
	readonly page: Page;
	readonly html: Locator;
	readonly breadcrumb: Locator;
	readonly sidebarToggle: Locator;
	/** The sidebar as shown on phone widths: a sheet (dialog) over the page. */
	readonly mobileSidebar: Locator;
	readonly themeSubMenuTrigger: Locator;
	readonly languageSubMenuTrigger: Locator;
	readonly licensesMenuItem: Locator;
	readonly logoutMenuItem: Locator;

	constructor(page: Page) {
		this.page = page;
		this.html = page.locator('html');
		this.breadcrumb = page.getByLabel('breadcrumb');
		this.sidebarToggle = page.getByRole('button', { name: 'Toggle Sidebar' }).first();
		this.mobileSidebar = page.getByRole('dialog', { name: 'Sidebar' });
		this.themeSubMenuTrigger = page.getByRole('menuitem', { name: /^(Theme|テーマ)$/ });
		this.languageSubMenuTrigger = page.getByRole('menuitem', { name: /^(Language|言語)$/ });
		this.licensesMenuItem = page.getByRole('menuitem', { name: /^(Licenses|ライセンス)$/ });
		this.logoutMenuItem = page.getByRole('menuitem', { name: /^(Log out|ログアウト)$/ });
	}

	breadcrumbItem(label: string): Locator {
		return this.breadcrumb.getByText(label);
	}

	userMenuTrigger(userName = 'Local E2E User'): Locator {
		return this.page.getByRole('button', { name: new RegExp(userName) });
	}

	async openMobileSidebar(): Promise<void> {
		await this.sidebarToggle.click();
	}

	async openUserMenu(userName?: string): Promise<void> {
		await this.userMenuTrigger(userName).click();
	}

	async navigateToLicenses(userName?: string): Promise<void> {
		await this.openUserMenu(userName);
		await this.licensesMenuItem.click();
	}

	async selectTheme(option: ThemeOption, userName?: string): Promise<void> {
		await this.openUserMenu(userName);
		await this.themeSubMenuTrigger.click();
		await this.page.getByRole('menuitem', { name: option }).click();
	}

	async selectLanguage(option: LanguageOption, userName?: string): Promise<void> {
		await this.openUserMenu(userName);
		await this.languageSubMenuTrigger.click();
		await this.page.getByRole('menuitem', { name: option }).click();
	}

	async signOut(userName?: string): Promise<void> {
		await this.openUserMenu(userName);
		await this.logoutMenuItem.click();
	}
}
