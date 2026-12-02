// Verifies that the production static SPA bundle under `build/` contains:
// 1. Zero occurrences of the debug-only mock IPC transport or dev seed credentials.
// 2. The external CSP-safe `theme-init.js` script tag and at most one inline <script>
//    (SvelteKit's bootstrap) in `build/index.html`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const appDir = resolve(import.meta.dir, '..');
const buildDir = join(appDir, 'build');
const devSeedPath = join(appDir, 'src-tauri', 'src', 'dev_seed.rs');

function readDevSeedConstants(): string[] {
	const source = readFileSync(devSeedPath, 'utf8');
	const emailMatch = source.match(/pub const DEFAULT_DEV_EMAIL:\s*&str\s*=\s*"([^"]+)";/);
	const passwordMatch = source.match(/pub const DEFAULT_DEV_PASSWORD:\s*&str\s*=\s*"([^"]+)";/);
	if (!emailMatch?.[1] || !passwordMatch?.[1]) {
		throw new Error(`Failed to parse DEFAULT_DEV_EMAIL / DEFAULT_DEV_PASSWORD from ${devSeedPath}`);
	}
	return [emailMatch[1], passwordMatch[1]];
}

function collectFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const stat = statSync(full);
		if (stat.isDirectory()) {
			out.push(...collectFiles(full));
		} else {
			out.push(full);
		}
	}
	return out;
}

function main(): number {
	if (!existsSync(buildDir)) {
		console.error(`Missing ${buildDir}. Run \`bun run build:web\` first.`);
		return 1;
	}

	const forbidden = [...readDevSeedConstants(), 'MockDesktopLocalClient', 'mockSetup'];
	const files = collectFiles(buildDir);
	let failures = 0;

	for (const file of files) {
		const bytes = readFileSync(file);
		for (const needle of forbidden) {
			if (bytes.includes(Buffer.from(needle, 'utf8'))) {
				console.error(
					`ERROR: production frontend bundle ${relative(appDir, file)} contains forbidden dev/mock string: ${needle}`
				);
				failures++;
			}
		}
	}

	const indexPath = join(buildDir, 'index.html');
	if (!existsSync(indexPath)) {
		console.error('ERROR: build/index.html is missing.');
		return 1;
	}
	const html = readFileSync(indexPath, 'utf8');
	if (!html.includes('<script src="/theme-init.js"></script>')) {
		console.error('ERROR: build/index.html must load external /theme-init.js.');
		failures++;
	}
	const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
	if (inlineScripts.length > 1) {
		console.error(
			`ERROR: expected at most 1 inline <script> (SvelteKit bootstrap) in build/index.html, found ${inlineScripts.length}.`
		);
		failures++;
	}

	if (failures > 0) {
		return 1;
	}

	console.log(
		`Verified ${files.length} production bundle file(s): zero mock/dev-seed strings and CSP-safe index.html.`
	);
	return 0;
}

process.exit(main());
