#!/usr/bin/env bun
/**
 * Opt-in `.svelte` screen branch coverage collector for `apps/desktop-local`.
 *
 * Runs the Playwright E2E and/or mock-screen suites (which already run against Vite dev with inline
 * source maps) with Chromium V8 JS coverage enabled, remaps executed and unvisited
 * `src/**\/*.svelte` files (excluding generated code and `src/lib/components/ui/**`) via
 * `ast-v8-to-istanbul`, and writes `coverage-summary.json`, `coverage-final.json`, `lcov.info`,
 * and `lcov-report/` into `test-reports/coverage/` — the same directory and format as
 * `bun run test:coverage`, with no thresholds.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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

const EXCLUDED_PREFIXES = ['src/lib/components/ui/', 'src/lib/paraglide/', 'src/lib/generated/'];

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

interface StoredScriptCov extends ScriptCov {
	source?: string;
}

function extractInlineSourceMap(code: string): RawSourceMap | null {
	const match = code.match(
		/\/\/# sourceMappingURL=data:application\/json;(?:charset=[^;]+;)?base64,([A-Za-z0-9+/=]+)/
	);
	if (!match?.[1]) return null;
	return JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) as RawSourceMap;
}

function normalizeSvelteSourceMap(rawMap: RawSourceMap, filePath: string): RawSourceMap {
	const copy: RawSourceMap = { ...rawMap };
	if (copy.sources.length === 1) {
		copy.sources = [filePath];
		if (!copy.sourcesContent?.[0]) {
			copy.sourcesContent = [readFileSync(filePath, 'utf8')];
		}
	}
	return copy;
}

async function convertModuleToIstanbul(
	appDir: string,
	filePath: string,
	code: string,
	rawMap: RawSourceMap,
	scriptCov: ScriptCov
): Promise<CoverageMapData> {
	const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
	const normalizedMap = normalizeSvelteSourceMap(rawMap, filePath);
	const converted = await convert({
		code,
		ast,
		sourceMap: normalizedMap as Parameters<typeof convert>[0]['sourceMap'],
		coverage: {
			...scriptCov,
			url: pathToFileURL(filePath).href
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

	const playwrightBin = join(appDir, 'node_modules', '.bin', 'playwright');

	try {
		// 1. Run requested Playwright suite(s) against Vite dev with Chromium V8 coverage enabled.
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

		// 2. Group raw V8 entries by `(pathname, sourceHash)` so identical compiled modules merge in V8
		//    and modules whose compile-time defines (`__MOCK_SCREENS__`) differ between suites merge at
		//    the Istanbul source-line level without byte-offset drift.
		const groups = new Map<
			string,
			{ pathname: string; source: string; processCovs: ProcessCov[] }
		>();
		const rawFiles = readdirSync(rawDir)
			.filter((name) => name.endsWith('.json'))
			.sort();
		for (const file of rawFiles) {
			const parsed = JSON.parse(readFileSync(join(rawDir, file), 'utf8')) as {
				result: StoredScriptCov[];
			};
			for (const script of parsed.result) {
				if (!script.source) continue;
				let pathname: string;
				try {
					pathname = decodeURIComponent(new URL(script.url).pathname);
				} catch {
					continue;
				}
				const filePath = resolve(appDir, pathname.replace(/^\//, ''));
				if (!isIncludedSvelteFile(appDir, filePath)) continue;
				const hash = createHash('sha256').update(script.source).digest('hex');
				const key = `${pathname}\0${hash}`;
				let group = groups.get(key);
				if (!group) {
					group = { pathname, source: script.source, processCovs: [] };
					groups.set(key, group);
				}
				group.processCovs.push({
					result: [
						{
							scriptId: script.scriptId,
							url: pathname,
							functions: script.functions
						}
					]
				});
			}
		}

		const coverageMap = createCoverageMap(previousCoverage ?? {});

		for (const group of groups.values()) {
			const filePath = resolve(appDir, group.pathname.replace(/^\//, ''));
			if (!existsSync(filePath)) continue;
			const rawMap = extractInlineSourceMap(group.source);
			if (!rawMap) continue;
			const merged = mergeProcessCovs(group.processCovs);
			const scriptCov = merged.result[0];
			if (!scriptCov) continue;
			const converted = await convertModuleToIstanbul(
				appDir,
				filePath,
				group.source,
				rawMap,
				scriptCov
			);
			coverageMap.merge(converted);
		}

		// 3. Add 0%-covered entries for `.svelte` files under `src/` that were never executed in this run.
		const coveredFiles = new Set(coverageMap.files());
		const allSvelteFiles = walkFiles(join(appDir, 'src')).filter((file) =>
			isIncludedSvelteFile(appDir, file)
		);
		const unvisited = allSvelteFiles.filter((file) => !coveredFiles.has(file));
		if (unvisited.length > 0) {
			const server = await createServer({
				root: appDir,
				logLevel: 'silent',
				server: { middlewareMode: true },
				appType: 'custom'
			});
			try {
				for (const filePath of unvisited) {
					const relUrl = `/${relative(appDir, filePath).replace(/\\/g, '/')}`;
					const transformed = await server.transformRequest(relUrl);
					if (!transformed?.code || !transformed.map) continue;
					const zeroConverted = await convertModuleToIstanbul(
						appDir,
						filePath,
						transformed.code,
						transformed.map as RawSourceMap,
						{
							scriptId: '0',
							url: pathToFileURL(filePath).href,
							functions: []
						}
					);
					const data = zeroConverted[filePath];
					if (data) {
						coverageMap.merge({ [filePath]: data });
					}
				}
			} finally {
				await server.close();
			}
		}

		// 4. Write Istanbul reports to `test-reports/coverage/` in the exact format of `test:coverage`.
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
	}
}

await main();
