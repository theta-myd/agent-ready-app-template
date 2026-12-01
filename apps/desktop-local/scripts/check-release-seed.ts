// Verifies two release-build security invariants for apps/desktop-local:
// 1. Building in release mode with the template's `com.example.*` identifier fails fast in build.rs.
// 2. Compiling a release binary with a non-placeholder identifier succeeds and contains NONE of
//    the debug-only dev seed credential strings (`demo@example.com`, `demo-local-password`).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const appDir = resolve(import.meta.dir, '..');
const tauriDir = join(appDir, 'src-tauri');
const confPath = join(tauriDir, 'tauri.conf.json');
const forbiddenStrings = ['demo@example.com', 'demo-local-password'];

function findReleaseBinary(): string {
	const ext = process.platform === 'win32' ? '.exe' : '';
	const candidate = join(tauriDir, 'target', 'release', `agent-ready-app-desktop-local${ext}`);
	if (!existsSync(candidate)) {
		throw new Error(`Expected release binary at ${candidate}`);
	}
	return candidate;
}

function main(): number {
	const originalConf = readFileSync(confPath, 'utf8');
	const parsed = JSON.parse(originalConf) as { identifier?: string };

	// Invariant 1: if the template placeholder is present, release check must fail fast.
	if (parsed.identifier?.toLowerCase().startsWith('com.example.')) {
		console.log('Checking that release profile rejects placeholder com.example.* identifier...');
		const rejectRun = spawnSync('cargo', ['check', '--release', '--locked'], {
			cwd: tauriDir,
			encoding: 'utf8'
		});
		if (rejectRun.status === 0) {
			console.error('ERROR: release build unexpectedly succeeded with placeholder identifier!');
			return 1;
		}
		const output = `${rejectRun.stdout}\n${rejectRun.stderr}`;
		if (!output.includes('com.example.')) {
			console.error('ERROR: release check failed for an unexpected reason:\n', output);
			return 1;
		}
		console.log('Verified: placeholder identifier rejected in release profile.');
	}

	// Invariant 2: compile a real release binary with a temporary non-placeholder identifier
	// and verify the debug-only dev seed literals are completely absent from the binary.
	const tempConf = JSON.stringify(
		{ ...parsed, identifier: 'org.ci-verify.agent-ready-app-local' },
		null,
		2
	);
	try {
		writeFileSync(confPath, `${tempConf}\n`, 'utf8');
		console.log('Building release binary to verify dev seed module is compiled out...');
		const buildRun = spawnSync('cargo', ['build', '--release', '--locked'], {
			cwd: tauriDir,
			stdio: 'inherit'
		});
		if (buildRun.error || buildRun.status !== 0) {
			console.error('ERROR: cargo build --release failed.');
			return 1;
		}

		const binPath = findReleaseBinary();
		const bytes = readFileSync(binPath);
		for (const needle of forbiddenStrings) {
			if (bytes.includes(Buffer.from(needle, 'utf8'))) {
				console.error(
					`ERROR: release binary ${binPath} contains forbidden dev seed string: ${needle}`
				);
				return 1;
			}
		}
		console.log(
			`Verified: release binary (${binPath}) contains zero dev seed credential literals.`
		);
		return 0;
	} finally {
		writeFileSync(confPath, originalConf, 'utf8');
	}
}

process.exit(main());
