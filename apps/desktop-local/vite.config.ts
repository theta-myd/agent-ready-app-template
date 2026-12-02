import { paraglideVitePlugin } from '@inlang/paraglide-js';
import staticAdapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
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

export default defineConfig({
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
		includeTaskLocation: true
	}
});
