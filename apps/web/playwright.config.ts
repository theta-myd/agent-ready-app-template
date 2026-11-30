import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const ENV_FILE_PATH = fileURLToPath(new URL('./.env', import.meta.url));

/**
 * A TCP port (1-65535) from `raw`, or undefined when it is unset or empty. Any other value throws:
 * falling back to the default port could run this checkout's tests against another checkout's server.
 */
function parsePort(raw: string | undefined, source: string): number | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) {
		return undefined;
	}
	const port = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
	if (!(port >= 1 && port <= 65535)) {
		throw new Error(`${source} must be a TCP port (1-65535), got ${JSON.stringify(trimmed)}`);
	}
	return port;
}

/** The value of `name` in `apps/web/.env`. Package scripts do not inherit `.env`, so the config reads it. */
function envFileValue(name: string): string | undefined {
	if (!existsSync(ENV_FILE_PATH)) {
		return undefined;
	}
	const line = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=(.*)$`, 'm');
	const value = readFileSync(ENV_FILE_PATH, 'utf8').match(line)?.[1];
	return value
		?.replace(/\s*#.*$/, '')
		.trim()
		.replace(/^(["'])(.*)\1$/, '$2');
}

// Set E2E_PORT (in the shell, or in apps/web/.env) when 4173 is taken, e.g. by another checkout or
// worktree running the E2E suite. The shell value wins. A value that is not a port fails the run.
const PORT =
	parsePort(process.env.E2E_PORT, 'E2E_PORT') ??
	parsePort(envFileValue('E2E_PORT'), 'E2E_PORT in apps/web/.env') ??
	4173;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: './e2e',
	outputDir: '.svelte-kit/test-results',
	fullyParallel: false,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	// The JSON report goes to test-reports/ because outputDir is wiped on every run.
	reporter: process.env.CI
		? [['github'], ['list'], ['json', { outputFile: 'test-reports/e2e.json' }]]
		: [['list'], ['json', { outputFile: 'test-reports/e2e.json' }]],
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
			// Fixed test-only values. Nothing is passed through from the shell or `.env`, because the JSON
			// report records `webServer.env` and must never contain a real secret or password.
			BETTER_AUTH_SECRET: 'e2e-test-only-better-auth-secret-0000',
			AUTH_ACCESS_MODE: 'allowlist',
			ENABLE_E2E_PASSWORD_AUTH: 'true',
			E2E_TEST_EMAIL: 'e2e@example.com',
			E2E_TEST_PASSWORD: 'e2e-local-password-1234'
		}
	}
});
