import { paraglideVitePlugin } from '@inlang/paraglide-js';
import staticAdapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { loadEnv } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { paraglideOptions } from './paraglide.config.js';

function resolveDevPort(): number {
	const raw = process.env.DESKTOP_LOCAL_DEV_PORT?.trim();
	if (!raw) return 5174;
	const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
	if (!(port >= 1 && port <= 65535)) {
		throw new Error(
			`DESKTOP_LOCAL_DEV_PORT must be a TCP port (1-65535), got ${JSON.stringify(raw)}`
		);
	}
	return port;
}

const devPort = resolveDevPort();

/**
 * Mock screens (`ENABLE_MOCK_SCREENS=true`, see "Mock Screens" in README.md) exist only in the
 * browser dev server (`mockEnabled()` also disables them inside the native Tauri shell). `vite build`
 * always compiles `__MOCK_SCREENS__` to `false`, whatever the environment says, so fixture states,
 * the `/mock` index and the signed-in IPC mock are removed from the production bundle
 * (`bun run check:web-bundle` verifies it). Vitest starts with it off; tests stub the global.
 *
 * The flag is read from the shell or from `.env` (package scripts do not inherit `.env`, so it is
 * loaded here). The shell value wins.
 */
function resolveMockScreens(command: 'build' | 'serve', mode: string): boolean {
	const flag = loadEnv(mode, import.meta.dirname, 'ENABLE_MOCK_SCREENS').ENABLE_MOCK_SCREENS;
	const requested = flag?.trim().toLowerCase() === 'true';
	if (requested && command === 'build') {
		console.warn(
			'ENABLE_MOCK_SCREENS=true is ignored by `vite build`: mock screens exist only in the dev server.'
		);
	}
	return requested && command === 'serve' && !process.env.VITEST;
}

export default defineConfig(({ command, mode }) => ({
	plugins: [
		tailwindcss(),
		paraglideVitePlugin(paraglideOptions),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: staticAdapter({
				pages: 'build',
				assets: 'build',
				fallback: 'index.html',
				precompress: false,
				strict: false
			})
		})
	],
	define: {
		__MOCK_SCREENS__: JSON.stringify(resolveMockScreens(command, mode))
	},
	clearScreen: false,
	server: {
		port: devPort,
		strictPort: true
	},
	test: {
		include: ['tests/**/*.test.ts'],
		environment: 'node',
		reporters: [...configDefaults.reporters, 'json'],
		outputFile: { json: 'test-reports/unit.json' },
		includeTaskLocation: true,
		// Opt-in coverage (`bun run test:coverage`); writes machine-readable summaries next to unit.json.
		coverage: {
			provider: 'v8',
			reportsDirectory: 'test-reports/coverage',
			reporter: ['text', 'json-summary', 'json', 'lcov'],
			include: ['src/**/*.{ts,js}'],
			exclude: [
				'src/lib/paraglide/**',
				'src/lib/generated/**',
				'src/lib/components/ui/**',
				'**/*.d.ts'
			]
		}
	}
}));
