import { paraglideVitePlugin } from '@inlang/paraglide-js';
import bunAdapter from '@sveltejs/adapter-bun';
import nodeAdapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { paraglideOptions } from './paraglide.config.js';

const adapterName = process.env.SVELTEKIT_ADAPTER?.trim().toLowerCase() || 'bun';
if (adapterName !== 'bun' && adapterName !== 'node') {
	throw new Error(`Unsupported SVELTEKIT_ADAPTER: "${adapterName}". Expected "bun" or "node".`);
}

// Opt-in unminified sourcemap build into `.svelte-kit/coverage-build` for `bun run test:coverage:screens`.
// Production builds (`bun run build`, `bun run build:lambda`) leave this off and write minified assets without sourcemaps.
const coverageBuild = process.env.SVELTEKIT_COVERAGE_BUILD === 'true';
if (coverageBuild && adapterName !== 'bun') {
	throw new Error('SVELTEKIT_COVERAGE_BUILD=true is only supported with SVELTEKIT_ADAPTER=bun.');
}

const adapter =
	adapterName === 'node'
		? nodeAdapter()
		: bunAdapter(coverageBuild ? { out: '.svelte-kit/coverage-build' } : undefined);

export default defineConfig({
	plugins: [
		tailwindcss(),
		paraglideVitePlugin(paraglideOptions),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter
		})
	],
	...(coverageBuild
		? {
				build: {
					sourcemap: true,
					minify: false
				}
			}
		: {}),
	ssr: {
		external: ['bun:sqlite', '@google-cloud/firestore', 'pg'],
		...(adapterName === 'node'
			? {
					noExternal: [
						/^postgres$/,
						/^better-auth(\/.*)?$/,
						/^@aws-sdk\/dsql-signer$/,
						/^@connectrpc\//,
						/^@bufbuild\//
					]
				}
			: {})
	},
	test: {
		include: ['tests/**/*.test.ts'],
		environment: 'node',
		// Keep the default console reporter and also write a machine-readable report for agents and CI.
		reporters: [...configDefaults.reporters, 'json'],
		outputFile: { json: 'test-reports/unit.json' },
		includeTaskLocation: true,
		// Opt-in coverage (`bun run test:coverage`); writes machine-readable summaries next to unit.json.
		coverage: {
			provider: 'v8',
			reportsDirectory: 'test-reports/coverage',
			reporter: ['text', 'json-summary', 'json', 'lcov'],
			include: ['src/**/*.{ts,js}', 'lambda/**/*.{ts,js}'],
			exclude: [
				'src/lib/paraglide/**',
				'src/lib/generated/**',
				'src/lib/gen/**',
				'src/lib/components/ui/**',
				'**/*.d.ts'
			]
		}
	}
});
