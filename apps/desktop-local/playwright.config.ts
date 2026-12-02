import { defineConfig, devices } from '@playwright/test';

function parsePort(raw: string | undefined, source: string): number | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	const port = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
	if (!(port >= 1 && port <= 65535)) {
		throw new Error(`${source} must be a TCP port (1-65535), got ${JSON.stringify(trimmed)}`);
	}
	return port;
}

const PORT = parsePort(process.env.DESKTOP_LOCAL_E2E_PORT, 'DESKTOP_LOCAL_E2E_PORT') ?? 4175;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: './e2e',
	outputDir: '.svelte-kit/test-results',
	fullyParallel: false,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	workers: 1,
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
		command: 'bun run dev:web -- --bypass-lock',
		url: BASE_URL,
		reuseExistingServer: !process.env.CI,
		timeout: 30_000,
		env: {
			DESKTOP_LOCAL_DEV_PORT: String(PORT)
		}
	}
});
