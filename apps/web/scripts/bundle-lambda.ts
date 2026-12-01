/**
 * Packages the AWS Lambda Web Functions (`nodejs26.x` ARM64) & `db-job` deployment artifact.
 *
 * Output layout:
 * - `.lambda/package/index.js`     Lambda Web Function entrypoint (`lambda/index.ts`)
 * - `.lambda/package/job.js`       Lambda Event Function `db-job` handler (`lambda/job.ts`)
 * - `.lambda/package/package.json` `{ "type": "module", "private": true }`
 * - `.lambda/package/build/`       `@sveltejs/adapter-node` build output (self-contained ESM)
 * - `.lambda/app.zip`              Uploadable deployment zip for S3 code bucket
 */
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const buildDir = join(root, 'build');
const outDir = join(root, '.lambda');
const pkgDir = join(outDir, 'package');
const zipPath = join(outDir, 'app.zip');

// Verify `build/` was produced by `@sveltejs/adapter-node` (`SVELTEKIT_ADAPTER=node`).
if (!existsSync(join(buildDir, 'handler.js')) || !existsSync(join(buildDir, 'adapter-node.js'))) {
	throw new Error(
		'Expected @sveltejs/adapter-node output in build/ (handler.js and adapter-node.js). Run `bun run build:lambda` first.'
	);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(pkgDir, { recursive: true });

const buildResult = await Bun.build({
	entrypoints: [join(root, 'lambda', 'index.ts'), join(root, 'lambda', 'job.ts')],
	outdir: pkgDir,
	target: 'node',
	format: 'esm',
	naming: '[name].js',
	minify: false
});

if (!buildResult.success) {
	for (const log of buildResult.logs) {
		console.error(log);
	}
	throw new Error('Failed to bundle Lambda entrypoints (lambda/index.ts, lambda/job.ts).');
}

cpSync(buildDir, join(pkgDir, 'build'), {
	recursive: true,
	filter: (src) => !src.endsWith('.map')
});

writeFileSync(
	join(pkgDir, 'package.json'),
	`${JSON.stringify({ type: 'module', private: true }, null, 2)}\n`,
	'utf8'
);

// -q: quiet, -r: recursive, -X: strip macOS extended attributes (._* / AppleDouble)
const zipResult = Bun.spawnSync(['zip', '-qrX', zipPath, '.'], {
	cwd: pkgDir,
	stdout: 'inherit',
	stderr: 'inherit'
});

if (zipResult.exitCode !== 0) {
	throw new Error(
		`Failed to package ${zipPath} (zip exited with code ${zipResult.exitCode}). Ensure the 'zip' CLI is installed.`
	);
}

const sizeMiB = (statSync(zipPath).size / 1024 / 1024).toFixed(2);
console.log(`Packaged ${zipPath} (${sizeMiB} MiB)`);
