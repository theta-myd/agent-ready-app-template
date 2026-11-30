import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const ENV_FILE_PATH = fileURLToPath(new URL('./.env', import.meta.url));

/** Parse a valid TCP port (1-65535), returning undefined if missing or out of range. */
function parsePort(raw: string | undefined): number | undefined {
	if (!raw) {
		return undefined;
	}
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		return undefined;
	}
	const port = Number(trimmed);
	return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

/** A numeric value from `apps/web/.env`. Package scripts do not inherit `.env`, so the config reads it. */
function envFileValue(name: string): string | undefined {
	if (!existsSync(ENV_FILE_PATH)) {
		return undefined;
	}
	const line = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?(\\d+)["']?\\s*(?:#.*)?$`, 'm');
	return readFileSync(ENV_FILE_PATH, 'utf8').match(line)?.[1];
}

// Set E2E_PORT (in the shell, or in apps/web/.env) when 4173 is taken, e.g. by another checkout or
// worktree running the E2E suite. The shell value wins.
const PORT = parsePort(process.env.E2E_PORT) ?? parsePort(envFileValue('E2E_PORT')) ?? 4173;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: './e2e',
	outputDir: '.svelte-kit/test-results',
	fullyParallel: false,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	reporter: process.env.CI ? [['github'], ['list']] : 'list',
	use: {
		baseURL: BASE_URL,
		trace: 'on-first-retry'
	},
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] }
		}
	],
	webServer: {
		command: 'bun ./build',
		url: `${BASE_URL}/api/health`,
		reuseExistingServer: !process.env.CI,
		timeout: 30_000,
		env: {
			NODE_ENV: 'production',
			PORT: String(PORT),
			SHUTDOWN_TIMEOUT: '2',
			ORIGIN: BASE_URL,
			PUBLIC_APP_URL: BASE_URL,
			BETTER_AUTH_URL: BASE_URL,
			BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || 'e2e-test-only-better-auth-secret-0000',
			AUTH_ACCESS_MODE: 'allowlist',
			ENABLE_E2E_PASSWORD_AUTH: 'true',
			E2E_TEST_EMAIL: process.env.E2E_TEST_EMAIL || 'e2e@example.com',
			E2E_TEST_PASSWORD: process.env.E2E_TEST_PASSWORD || 'e2e-local-password-1234'
		}
	}
});
