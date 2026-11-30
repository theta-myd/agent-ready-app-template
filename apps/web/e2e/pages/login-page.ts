import type { Locator, Page } from '@playwright/test';

export type ThemeOption = 'Light' | 'Dark' | 'System';
export type LanguageOption = 'English' | '日本語';

export class LoginPage {
	readonly page: Page;
	readonly html: Locator;
	readonly heading: Locator;
	readonly googleSignInButton: Locator;
	readonly cognitoSignInButton: Locator;
	readonly localLoginSeparator: Locator;
	readonly themeToggleButton: Locator;
	readonly languageToggleButton: Locator;
	readonly emailInput: Locator;
	readonly passwordInput: Locator;
	readonly emailSignInButton: Locator;
	readonly errorAlert: Locator;

	constructor(page: Page) {
		this.page = page;
		this.html = page.locator('html');
		this.heading = page.getByText('Welcome back');
		this.googleSignInButton = page.getByRole('button', { name: 'Sign in with Google' });
		this.cognitoSignInButton = page.getByRole('button', { name: 'Sign in with Cognito' });
		this.localLoginSeparator = page.getByText('Local / E2E Test Login');
		this.themeToggleButton = page.getByRole('button', {
			name: /^(Toggle theme|テーマを切り替え)$/
		});
		this.languageToggleButton = page.getByRole('button', {
			name: /^(Change language|言語を切り替え)$/
		});
		this.emailInput = page.getByLabel(/^(Email|メールアドレス)$/);
		this.passwordInput = page.getByLabel(/^(Password|パスワード)$/);
		this.emailSignInButton = page.getByRole('button', {
			name: /^(Sign in with Email|メールアドレスでサインイン)$/
		});
		this.errorAlert = page.getByRole('alert').filter({
			hasText: /Authentication error|認証エラー/
		});
	}

	async goto(): Promise<void> {
		await this.page.goto('/login');
	}

	themeMenuItem(option: ThemeOption): Locator {
		return this.page.getByRole('menuitem', { name: option });
	}

	languageMenuItem(option: LanguageOption): Locator {
		return this.page.getByRole('menuitem', { name: option });
	}

	async selectTheme(option: ThemeOption): Promise<void> {
		await this.themeToggleButton.click();
		await this.themeMenuItem(option).click();
	}

	async selectLanguage(option: LanguageOption): Promise<void> {
		await this.languageToggleButton.click();
		await this.languageMenuItem(option).click();
	}

	async signInWithEmail(email: string, password: string): Promise<void> {
		await this.emailInput.fill(email);
		await this.passwordInput.fill(password);
		await this.emailSignInButton.click();
	}
}
