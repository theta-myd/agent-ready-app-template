#!/usr/bin/env bun
/**
 * Opt-in `.svelte` screen branch coverage collector for `apps/web`.
 *
 * Builds an isolated, unminified sourcemap bundle into `.svelte-kit/coverage-build` (never touching
 * production `./build`), runs the Playwright E2E and/or mock-screen suites with Chromium V8 JS
 * coverage enabled, remaps executed and unvisited `src/**\/*.svelte` files (excluding generated code
 * and `src/lib/components/ui/**`) via `ast-v8-to-istanbul`, and writes `coverage-summary.json`,
 * `coverage-final.json`, `lcov.info`, and `lcov-report/` into `test-reports/coverage/` — the same
 * directory and format as `bun run test:coverage`, with no thresholds.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mergeProcessCovs, type ProcessCov, type ScriptCov } from '@bcoe/v8-coverage';
import { type CoverageMapData, createCoverageMap } from '@vitest/istanbul-lib-coverage';
import { create, createContext, getDefaultWatermarks } from '@vitest/istanbul-lib-report';
import { parse } from 'acorn';
import { convert } from 'ast-v8-to-istanbul';
import { createServer } from 'vite';

type Suite = 'all' | 'e2e' | 'mock';

interface CliOptions {
	suite: Suite;
	merge: boolean;
	help: boolean;
}

const HELP_TEXT = `Usage: bun run test:coverage:screens [-- [options]]

Collects Chromium V8 branch coverage for .svelte screen files during Playwright runs and writes
Istanbul reports (coverage-summary.json, coverage-final.json, lcov.info, lcov-report/) to
test-reports/coverage/. No coverage thresholds are enforced.

Options:
  --suite <all|e2e|mock>  Which Playwright suite(s) to run (default: all)
  --merge                 Merge with existing test-reports/coverage/coverage-final.json
                          (from \`bun run test:coverage\`) into one combined report
  -h, --help              Show this help message
`;

function parseArgs(argv: string[]): CliOptions {
	const options: CliOptions = { suite: 'all', merge: false, help: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--') continue;
		if (arg === '-h' || arg === '--help') {
			options.help = true;
		} else if (arg === '--merge') {
			options.merge = true;
		} else if (arg.startsWith('--suite=')) {
			const val = arg.slice('--suite='.length);
			if (val !== 'all' && val !== 'e2e' && val !== 'mock') {
				throw new Error(`Invalid --suite "${val}". Expected "all", "e2e", or "mock".`);
			}
			options.suite = val;
		} else if (arg === '--suite') {
			const val = argv[++i];
			if (val !== 'all' && val !== 'e2e' && val !== 'mock') {
				throw new Error(`Invalid --suite "${val ?? ''}". Expected "all", "e2e", or "mock".`);
			}
			options.suite = val;
		} else {
			throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
		}
	}
	return options;
}

const EXCLUDED_PREFIXES = [
	'src/lib/components/ui/',
	'src/lib/paraglide/',
	'src/lib/generated/',
	'src/lib/gen/'
];

function isIncludedSvelteFile(appDir: string, absPath: string): boolean {
	const rel = relative(appDir, absPath).replace(/\\/g, '/');
	if (!rel.startsWith('src/') || !rel.endsWith('.svelte')) return false;
	return !EXCLUDED_PREFIXES.some((prefix) => rel.startsWith(prefix));
}

function runSubprocess(cmd: string[], cwd: string, env: Record<string, string | undefined>): void {
	const mergedEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries({ ...process.env, ...env })) {
		if (value !== undefined) mergedEnv[key] = value;
	}
	const result = Bun.spawnSync(cmd, {
		cwd,
		env: mergedEnv,
		stdin: 'inherit',
		stdout: 'inherit',
		stderr: 'inherit'
	});
	if (result.exitCode !== 0) {
		throw new Error(`Command failed (${result.exitCode}): ${cmd.join(' ')}`);
	}
}

function walkFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			out.push(...walkFiles(full));
		} else {
			out.push(full);
		}
	}
	return out;
}

interface RawSourceMap {
	version: number;
	sources: string[];
	sourcesContent?: (string | null)[];
	names?: string[];
	mappings: string;
	file?: string;
}

function loadChunkSourceMap(
	appDir: string,
	mapPath: string
): { rawMap: RawSourceMap; includedSources: string[] } | null {
	if (!existsSync(mapPath)) return null;
	const rawMap = JSON.parse(readFileSync(mapPath, 'utf8')) as RawSourceMap;
	const mapDir = dirname(mapPath);
	const resolvedSources = rawMap.sources.map((src) => resolve(mapDir, src));
	const includedSources = resolvedSources.filter((src) => isIncludedSvelteFile(appDir, src));
	if (includedSources.length === 0) return null;
	rawMap.sources = resolvedSources;
	return { rawMap, includedSources };
}

async function convertChunkToIstanbul(
	appDir: string,
	jsPath: string,
	rawMap: RawSourceMap,
	scriptCov: ScriptCov
): Promise<CoverageMapData> {
	return convertCodeToIstanbul(appDir, jsPath, readFileSync(jsPath, 'utf8'), rawMap, scriptCov);
}

async function convertCodeToIstanbul(
	appDir: string,
	modulePath: string,
	code: string,
	rawMap: RawSourceMap,
	scriptCov: ScriptCov
): Promise<CoverageMapData> {
	const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
	// A Vite dev transform of a single `.svelte` file maps back to that file only; pin the source to its
	// absolute path so the Istanbul key matches the files walked under `src/`.
	const sourceMap =
		rawMap.sources.length === 1 && modulePath.endsWith('.svelte')
			? { ...rawMap, sources: [modulePath] }
			: rawMap;
	const converted = await convert({
		code,
		ast,
		sourceMap: sourceMap as Parameters<typeof convert>[0]['sourceMap'],
		coverage: {
			...scriptCov,
			url: pathToFileURL(modulePath).href
		}
	});
	const filtered: CoverageMapData = {};
	for (const [file, data] of Object.entries(converted)) {
		if (isIncludedSvelteFile(appDir, file)) {
			filtered[file] = data;
		}
	}
	return filtered;
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(HELP_TEXT);
		return;
	}

	const appDir = resolve(import.meta.dir, '..');
	const buildDir = join(appDir, '.svelte-kit', 'coverage-build');
	const clientDir = join(buildDir, 'client');
	const rawDir = join(appDir, '.svelte-kit', 'e2e-coverage-raw');
	const reportDir = join(appDir, 'test-reports', 'coverage');
	const existingFinalPath = join(reportDir, 'coverage-final.json');

	let previousCoverage: CoverageMapData | null = null;
	if (options.merge) {
		if (existsSync(existingFinalPath)) {
			const parsed = JSON.parse(readFileSync(existingFinalPath, 'utf8')) as CoverageMapData;
			// Drop previous `.svelte` entries so repeated `--merge` runs replace screen coverage
			// with the fresh Playwright run instead of doubling `.svelte` hit counts.
			previousCoverage = Object.fromEntries(
				Object.entries(parsed).filter(([file]) => !file.endsWith('.svelte'))
			);
		} else {
			console.warn(
				`--merge requested, but ${relative(appDir, existingFinalPath)} was not found. ` +
					'Run `bun run test:coverage` first to combine unit and screen coverage.'
			);
		}
	}

	rmSync(rawDir, { recursive: true, force: true });
	mkdirSync(rawDir, { recursive: true });

	const bunBin = process.execPath;
	const viteBin = join(appDir, 'node_modules', '.bin', 'vite');
	const playwrightBin = join(appDir, 'node_modules', '.bin', 'playwright');

	try {
		// 1. Build isolated sourcemap bundle under `.svelte-kit/coverage-build` (never touches `./build`).
		runSubprocess([bunBin, 'scripts/compile-i18n.ts'], appDir, {});
		runSubprocess([bunBin, 'scripts/generate-licenses.ts'], appDir, {});
		runSubprocess([bunBin, '--bun', viteBin, 'build'], appDir, {
			SVELTEKIT_ADAPTER: 'bun',
			SVELTEKIT_COVERAGE_BUILD: 'true'
		});

		// 2. Run requested Playwright suite(s) with Chromium V8 coverage enabled.
		const commonEnv = {
			E2E_COVERAGE: 'true',
			E2E_COVERAGE_DIR: rawDir
		};
		if (options.suite === 'all' || options.suite === 'e2e') {
			runSubprocess([playwrightBin, 'test'], appDir, {
				...commonEnv,
				E2E_MOCK_SCREENS: 'false'
			});
		}
		if (options.suite === 'all' || options.suite === 'mock') {
			runSubprocess([playwrightBin, 'test'], appDir, {
				...commonEnv,
				E2E_MOCK_SCREENS: 'true'
			});
		}

		// 3. Merge raw V8 coverage per chunk pathname (normalizing across E2E/mock server ports).
		const rawFiles = readdirSync(rawDir)
			.filter((name) => name.endsWith('.json'))
			.sort();
		const processCovs: ProcessCov[] = [];
		for (const file of rawFiles) {
			const parsed = JSON.parse(readFileSync(join(rawDir, file), 'utf8')) as ProcessCov;
			const normalized: ScriptCov[] = [];
			for (const script of parsed.result) {
				try {
					const pathname = decodeURIComponent(new URL(script.url).pathname);
					if (!pathname.startsWith('/_app/immutable/')) continue;
					normalized.push({ ...script, url: pathname });
				} catch {
					// Skip malformed URLs.
				}
			}
			if (normalized.length > 0) {
				processCovs.push({ result: normalized });
			}
		}

		const mergedV8 = processCovs.length > 0 ? mergeProcessCovs(processCovs) : { result: [] };
		const coverageMap = createCoverageMap(previousCoverage ?? {});

		for (const scriptCov of mergedV8.result) {
			const jsPath = resolve(clientDir, scriptCov.url.replace(/^\//, ''));
			if (!existsSync(jsPath)) continue;
			const loaded = loadChunkSourceMap(appDir, `${jsPath}.map`);
			if (!loaded) continue;
			const converted = await convertChunkToIstanbul(appDir, jsPath, loaded.rawMap, scriptCov);
			coverageMap.merge(converted);
		}

		// 4. Add 0%-covered entries for compiled `.svelte` screens never executed in this run.
		const coveredFiles = new Set(coverageMap.files());
		const mapFiles = walkFiles(join(clientDir, '_app', 'immutable')).filter((file) =>
			file.endsWith('.js.map')
		);
		for (const mapPath of mapFiles) {
			const loaded = loadChunkSourceMap(appDir, mapPath);
			if (!loaded) continue;
			const missing = loaded.includedSources.filter((src) => !coveredFiles.has(src));
			if (missing.length === 0) continue;
			const jsPath = mapPath.slice(0, -'.map'.length);
			if (!existsSync(jsPath)) continue;
			const zeroConverted = await convertChunkToIstanbul(appDir, jsPath, loaded.rawMap, {
				scriptId: '0',
				url: pathToFileURL(jsPath).href,
				functions: []
			});
			for (const file of missing) {
				const data = zeroConverted[file];
				if (data) {
					coverageMap.merge({ [file]: data });
					coveredFiles.add(file);
				}
			}
		}

		// 5. Files that no client chunk contains (e.g. components not imported by any route yet) still
		//    belong in the denominator: compile them through Vite's dev transform and add them at 0%.
		const unbundled = walkFiles(join(appDir, 'src')).filter(
			(file) => isIncludedSvelteFile(appDir, file) && !coveredFiles.has(file)
		);
		if (unbundled.length > 0) {
			const server = await createServer({
				root: appDir,
				logLevel: 'silent',
				server: { middlewareMode: true, hmr: false },
				appType: 'custom'
			});
			try {
				for (const filePath of unbundled) {
					const relUrl = `/${relative(appDir, filePath).replace(/\\/g, '/')}`;
					const transformed = await server.transformRequest(relUrl);
					if (!transformed?.code || !transformed.map) continue;
					const zeroConverted = await convertCodeToIstanbul(
						appDir,
						filePath,
						transformed.code,
						transformed.map as RawSourceMap,
						{ scriptId: '0', url: pathToFileURL(filePath).href, functions: [] }
					);
					const data = zeroConverted[filePath];
					if (data) {
						coverageMap.merge({ [filePath]: data });
						coveredFiles.add(filePath);
					}
				}
			} finally {
				await server.close();
			}
		}

		// 6. Write Istanbul reports to `test-reports/coverage/` in the exact format of `test:coverage`.
		rmSync(reportDir, { recursive: true, force: true });
		mkdirSync(reportDir, { recursive: true });
		const context = createContext({
			dir: reportDir,
			coverageMap,
			watermarks: getDefaultWatermarks()
		});
		for (const reporter of ['text', 'json-summary', 'json', 'lcov'] as const) {
			create(reporter, { projectRoot: appDir }).execute(context);
		}
	} finally {
		rmSync(rawDir, { recursive: true, force: true });
		rmSync(buildDir, { recursive: true, force: true });
	}
}

await main();
