import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { baseLocale, getLocale, locales } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';

const messagesDir = join(import.meta.dirname, '..', 'messages');

function loadCatalog(locale: string): Record<string, string> {
	const raw = JSON.parse(readFileSync(join(messagesDir, `${locale}.json`), 'utf8')) as Record<
		string,
		unknown
	>;
	const entries: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (key === '$schema') continue;
		if (typeof value !== 'string') {
			throw new Error(`Expected string message for "${key}" in ${locale}.json`);
		}
		entries[key] = value;
	}
	return entries;
}

function extractPlaceholders(template: string): string[] {
	const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
	return [...new Set(matches)].sort();
}

describe('Paraglide i18n catalogs and runtime', () => {
	it('configures English as baseLocale and supports en and ja', () => {
		expect(baseLocale).toBe('en');
		expect(locales).toEqual(['en', 'ja']);
	});

	it('keeps exact key parity and placeholder parity between en.json and ja.json', () => {
		const en = loadCatalog('en');
		const ja = loadCatalog('ja');

		const enKeys = Object.keys(en).sort();
		const jaKeys = Object.keys(ja).sort();
		expect(jaKeys).toEqual(enKeys);
		expect(enKeys.length).toBeGreaterThan(0);

		for (const key of enKeys) {
			expect(en[key].trim().length, `Empty en message for ${key}`).toBeGreaterThan(0);
			expect(ja[key].trim().length, `Empty ja message for ${key}`).toBeGreaterThan(0);
			expect(extractPlaceholders(ja[key]), `Placeholder mismatch for ${key}`).toEqual(
				extractPlaceholders(en[key])
			);
		}
	});

	it('renders compiled English and Japanese messages via explicit locale option', () => {
		expect(m.login_welcome_back({}, { locale: 'en' })).toBe('Welcome back');
		expect(m.login_welcome_back({}, { locale: 'ja' })).toBe('Welcome back');
		expect(m.login_desc_e2e({}, { locale: 'ja' })).toBe(
			'E2E テストアカウントでサインインしてください'
		);
		expect(m.login_sign_in_email({}, { locale: 'ja' })).toBe('メールアドレスでサインイン');
		expect(m.login_sign_in_microsoft({}, { locale: 'en' })).toBe('Sign in with Microsoft');
		expect(m.login_sign_in_microsoft({}, { locale: 'ja' })).toBe('Microsoft でサインイン');
		expect(m.overview_signed_in_as({ email: 'dev@example.com' }, { locale: 'en' })).toBe(
			'Signed in as dev@example.com'
		);
		expect(m.overview_signed_in_as({ email: 'dev@example.com' }, { locale: 'ja' })).toBe(
			'dev@example.com としてサインイン中'
		);
		expect(m.todos_err_title_too_long({ max: '200' }, { locale: 'ja' })).toContain('200');
	});

	it('isolates request locale with AsyncLocalStorage in paraglideMiddleware', async () => {
		const jaReq = new Request('http://localhost:5173/login', {
			headers: { cookie: 'PARAGLIDE_LOCALE=ja' }
		});
		const enReq = new Request('http://localhost:5173/login', {
			headers: { cookie: 'PARAGLIDE_LOCALE=en', 'accept-language': 'ja-JP,ja;q=0.9' }
		});
		const acceptJaReq = new Request('http://localhost:5173/login', {
			headers: { 'accept-language': 'ja-JP,ja;q=0.9,en;q=0.8' }
		});

		const [jaResult, enResult, acceptJaResult] = await Promise.all([
			paraglideMiddleware(jaReq, async ({ locale }) => {
				await Promise.resolve();
				return new Response(`${locale}:${getLocale()}:${m.nav_overview()}`);
			}),
			paraglideMiddleware(enReq, async ({ locale }) => {
				await Promise.resolve();
				return new Response(`${locale}:${getLocale()}:${m.nav_overview()}`);
			}),
			paraglideMiddleware(acceptJaReq, async ({ locale }) => {
				await Promise.resolve();
				return new Response(`${locale}:${getLocale()}:${m.nav_overview()}`);
			})
		]);

		expect(await jaResult.text()).toBe('ja:ja:概要');
		expect(await enResult.text()).toBe('en:en:Overview');
		expect(await acceptJaResult.text()).toBe('ja:ja:概要');
	});
});
