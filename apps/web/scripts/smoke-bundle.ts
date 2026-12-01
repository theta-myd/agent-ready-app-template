/**
 * End-to-end smoke test for packaged production bundles before deployment.
 *
 * Targets:
 * - `--target=lambda` (default): verifies `.lambda/package/` + `.lambda/app.zip` artifacts,
 *   extracts `.lambda/app.zip` (the file that is uploaded) into a temporary directory outside the
 *   project and starts its `index.js` there under Node.js 26+ (matching Lambda Web Functions
 *   `nodejs26.x`), so a module that is missing from the zip is not resolved from
 *   `apps/web/node_modules`. Uses CloudFront viewer headers (`x-viewer-host`, `x-viewer-proto`,
 *   `x-client-ip`) and plain smoke env vars (zero AWS calls), and validates health/security
 *   headers, CSRF origin checks, licenses artifact, and graceful SIGTERM shutdown within the
 *   Lambda shutdown budget.
 * - `--target=bun`: verifies `build/` artifacts, starts `bun ./build` with container reverse-proxy
 *   headers (`x-forwarded-host`, `x-forwarded-proto`), and runs the same live checks.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export type SmokeTarget = 'lambda' | 'bun';

export interface CliOptions {
	target: SmokeTarget;
	requireNode26: boolean;
}

export interface TargetHeaderConfig {
	readonly hostHeader: string;
	readonly protocolHeader: string;
	readonly addressHeader?: string;
}

export const SMOKE_HOST = 'app.example.test';
export const SMOKE_ORIGIN = `https://${SMOKE_HOST}`;
export const EVIL_ORIGIN = 'https://evil.example.test';
export const SMOKE_CLIENT_IP = '203.0.113.10';
export const LICENSES_BANNER = 'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION';

/** Matches `SHUTDOWN_MS` in `apps/web/lambda/server.ts` (Lambda SIGKILLs 1000ms after SIGTERM). */
export const LAMBDA_SHUTDOWN_BUDGET_MS = 800;
/** Budget for `adapter-bun` graceful shutdown (`SHUTDOWN_TIMEOUT=2`). */
export const BUN_SHUTDOWN_BUDGET_MS = 2000;

export const TARGET_HEADERS: Record<SmokeTarget, TargetHeaderConfig> = {
	lambda: {
		hostHeader: 'x-viewer-host',
		protocolHeader: 'x-viewer-proto',
		addressHeader: 'x-client-ip'
	},
	bun: {
		hostHeader: 'x-forwarded-host',
		protocolHeader: 'x-forwarded-proto'
	}
};

/** Per-request timeout, so a server that accepts a connection but never answers cannot hang CI. */
const REQUEST_TIMEOUT_MS = 5000;

const REQUIRED_LAMBDA_ZIP_ENTRIES = [
	'index.js',
	'job.js',
	'package.json',
	'build/handler.js',
	'build/licenses.txt'
] as const;

const MINIMAL_HOST_ENV_KEYS = [
	'PATH',
	'HOME',
	'TMPDIR',
	'TEMP',
	'TMP',
	'LANG',
	'LC_ALL',
	'TZ',
	'SYSTEMROOT',
	'COMSPEC',
	'PATHEXT'
] as const;

export function parseSmokeArgs(argv: readonly string[]): CliOptions {
	let target: SmokeTarget = 'lambda';
	let requireNode26 = false;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--') continue;
		if (arg === '--require-node26') {
			requireNode26 = true;
			continue;
		}
		if (arg === '--target') {
			const next = argv[i + 1];
			if (!next) {
				throw new Error('Missing value for --target (expected "lambda" or "bun").');
			}
			i += 1;
			if (next !== 'lambda' && next !== 'bun') {
				throw new Error(`Unsupported --target="${next}". Expected "lambda" or "bun".`);
			}
			target = next;
			continue;
		}
		if (arg.startsWith('--target=')) {
			const value = arg.slice('--target='.length);
			if (value !== 'lambda' && value !== 'bun') {
				throw new Error(`Unsupported --target="${value}". Expected "lambda" or "bun".`);
			}
			target = value;
			continue;
		}
		throw new Error(
			`Unknown argument "${arg}". Supported flags: --target=lambda|bun, --require-node26.`
		);
	}

	return { target, requireNode26 };
}

export function parseNodeMajorVersion(versionOutput: string | null | undefined): number | null {
	if (!versionOutput) return null;
	const match = /^\s*v?(\d+)\.\d+\.\d+/.exec(versionOutput);
	if (!match) return null;
	const major = Number(match[1]);
	return Number.isInteger(major) ? major : null;
}

export interface RuntimeSelection {
	command: string[];
	runtimeLabel: string;
	isNode26Plus: boolean;
	warning?: string;
}

function defaultProbeNodeVersion(): string | null {
	const result = spawnSync('node', ['-v'], { encoding: 'utf8' });
	if (result.error || result.status !== 0) {
		return null;
	}
	return result.stdout.trim() || null;
}

/**
 * Selects the Node.js 26+ runtime matching AWS Lambda Web Functions (`nodejs26.x`).
 * Falls back to `bun` only when `requireNode26` is false and Node 26+ is unavailable locally.
 */
export function selectLambdaRuntime(
	entrypoint: string,
	options: {
		requireNode26?: boolean;
		probeNodeVersion?: () => string | null;
		bunExecutable?: string;
	} = {}
): RuntimeSelection {
	const probe = options.probeNodeVersion ?? defaultProbeNodeVersion;
	const rawVersion = probe();
	const major = parseNodeMajorVersion(rawVersion);

	if (major !== null && major >= 26) {
		const normalizedVersion = rawVersion?.trim() ?? `v${major}`;
		return {
			command: ['node', entrypoint],
			runtimeLabel: `node ${normalizedVersion}`,
			isNode26Plus: true
		};
	}

	const detected = rawVersion ? rawVersion.trim() : 'not found on PATH';
	if (options.requireNode26) {
		throw new Error(
			`Node.js >= 26 is required for Lambda bundle smoke test (--require-node26), but detected: ${detected}.`
		);
	}

	const bunBin = options.bunExecutable ?? 'bun';
	return {
		command: [bunBin, entrypoint],
		runtimeLabel: `${bunBin} (fallback; node >= 26 unavailable)`,
		isNode26Plus: false,
		warning: `Node.js >= 26 not available (${detected}); falling back to ${bunBin}. Pass --require-node26 in CI to enforce Node.js 26+ parity.`
	};
}

export function requiredArtifactsForTarget(target: SmokeTarget): readonly string[] {
	if (target === 'lambda') {
		return [
			'.lambda/package/index.js',
			'.lambda/package/job.js',
			'.lambda/package/package.json',
			'.lambda/package/build/handler.js',
			'.lambda/package/build/licenses.txt',
			'.lambda/app.zip'
		];
	}
	return ['build/index.js', 'build/licenses.txt'];
}

export interface ZipEntry {
	name: string;
	/** Compression method: 0 = stored, 8 = deflate. */
	method: number;
	compressedSize: number;
	localHeaderOffset: number;
}

/**
 * Reads the Central Directory of a ZIP archive without external CLI tools.
 */
export function readZipCentralDirectory(zipBytes: Uint8Array): ZipEntry[] {
	const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
	const minEocd = 22;
	if (zipBytes.byteLength < minEocd) {
		throw new Error('Archive is too small to be a valid ZIP file.');
	}

	// End of Central Directory (EOCD) signature: 0x06054b50
	const searchFloor = Math.max(0, zipBytes.byteLength - 65557);
	let eocdOffset = -1;
	for (let offset = zipBytes.byteLength - minEocd; offset >= searchFloor; offset -= 1) {
		if (view.getUint32(offset, true) === 0x06054b50) {
			eocdOffset = offset;
			break;
		}
	}
	if (eocdOffset === -1) {
		throw new Error('ZIP End of Central Directory record not found.');
	}

	const totalEntries = view.getUint16(eocdOffset + 10, true);
	const centralDirOffset = view.getUint32(eocdOffset + 16, true);
	const decoder = new TextDecoder('utf-8');
	const entries: ZipEntry[] = [];

	let cursor = centralDirOffset;
	for (let i = 0; i < totalEntries; i += 1) {
		if (cursor + 46 > zipBytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
			throw new Error(`Invalid ZIP Central Directory header at offset ${cursor}.`);
		}
		const nameLength = view.getUint16(cursor + 28, true);
		const extraLength = view.getUint16(cursor + 30, true);
		const commentLength = view.getUint16(cursor + 32, true);
		const nameStart = cursor + 46;
		const nameEnd = nameStart + nameLength;
		if (nameEnd > zipBytes.byteLength) {
			throw new Error(`Truncated ZIP entry filename at offset ${cursor}.`);
		}
		entries.push({
			name: decoder.decode(zipBytes.subarray(nameStart, nameEnd)),
			method: view.getUint16(cursor + 10, true),
			compressedSize: view.getUint32(cursor + 20, true),
			localHeaderOffset: view.getUint32(cursor + 42, true)
		});
		cursor = nameEnd + extraLength + commentLength;
	}

	return entries;
}

/**
 * Reads entry names from a ZIP archive's Central Directory without external CLI tools.
 */
export function listZipEntries(zipBytes: Uint8Array): string[] {
	return readZipCentralDirectory(zipBytes).map((entry) => entry.name);
}

/**
 * Extracts a ZIP archive (stored or deflated entries) into `destDir` and returns the extracted
 * file names. Refuses entry names that would be written outside `destDir`.
 */
export function extractZipArchive(zipBytes: Uint8Array, destDir: string): string[] {
	const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
	const extracted: string[] = [];

	for (const entry of readZipCentralDirectory(zipBytes)) {
		const segments = entry.name.split('/');
		if (
			entry.name.startsWith('/') ||
			entry.name.includes('\\') ||
			/^[A-Za-z]:/.test(entry.name) ||
			segments.includes('..')
		) {
			throw new Error(`Refusing to extract unsafe ZIP entry name "${entry.name}".`);
		}
		const target = join(destDir, ...segments);
		if (entry.name.endsWith('/')) {
			mkdirSync(target, { recursive: true });
			continue;
		}

		const local = entry.localHeaderOffset;
		if (local + 30 > zipBytes.byteLength || view.getUint32(local, true) !== 0x04034b50) {
			throw new Error(`Invalid ZIP local file header for "${entry.name}".`);
		}
		const dataStart =
			local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
		const dataEnd = dataStart + entry.compressedSize;
		if (dataEnd > zipBytes.byteLength) {
			throw new Error(`Truncated ZIP entry data for "${entry.name}".`);
		}
		const raw = zipBytes.subarray(dataStart, dataEnd);

		let content: Uint8Array;
		if (entry.method === 0) {
			content = raw;
		} else if (entry.method === 8) {
			content = inflateRawSync(raw);
		} else {
			throw new Error(
				`Unsupported ZIP compression method ${entry.method} for "${entry.name}" (expected stored or deflate).`
			);
		}

		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
		extracted.push(entry.name);
	}

	return extracted;
}

export function verifyArtifacts(
	rootDir: string,
	target: SmokeTarget
): {
	licensesPath: string;
	errors: string[];
} {
	const errors: string[] = [];
	const required = requiredArtifactsForTarget(target);

	for (const relPath of required) {
		const fullPath = join(rootDir, relPath);
		if (!existsSync(fullPath)) {
			errors.push(`Missing required artifact: ${relPath}`);
			continue;
		}
		const stats = statSync(fullPath);
		if (!stats.isFile() || stats.size === 0) {
			errors.push(`Required artifact is empty or not a regular file: ${relPath}`);
		}
	}

	const licensesRel =
		target === 'lambda' ? '.lambda/package/build/licenses.txt' : 'build/licenses.txt';
	const licensesPath = join(rootDir, licensesRel);
	if (existsSync(licensesPath) && statSync(licensesPath).size > 0) {
		const content = readFileSync(licensesPath, 'utf8');
		if (!content.includes(LICENSES_BANNER)) {
			errors.push(
				`Licenses artifact ${licensesRel} is missing expected banner "${LICENSES_BANNER}".`
			);
		}
	}

	if (target === 'lambda') {
		const zipPath = join(rootDir, '.lambda/app.zip');
		if (existsSync(zipPath) && statSync(zipPath).size > 0) {
			try {
				const entries = new Set(listZipEntries(readFileSync(zipPath)));
				for (const expectedEntry of REQUIRED_LAMBDA_ZIP_ENTRIES) {
					if (!entries.has(expectedEntry)) {
						errors.push(
							`Lambda deployment zip (.lambda/app.zip) is missing entry "${expectedEntry}".`
						);
					}
				}
			} catch (error) {
				errors.push(
					`Failed to inspect .lambda/app.zip: ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}
	}

	return { licensesPath, errors };
}

/**
 * Builds an isolated child process environment with no AWS credentials, no SSM/Secrets Manager
 * references, and no `ORIGIN` override (so the adapter must resolve origin via `HOST_HEADER` and
 * `PROTOCOL_HEADER`, proving reverse-proxy / CloudFront viewer header CSRF wiring works).
 */
export function buildSmokeEnv(options: {
	target: SmokeTarget;
	port: number;
	hasLightBackend: boolean;
	baseEnv?: Record<string, string | undefined>;
}): Record<string, string> {
	const sourceEnv = options.baseEnv ?? process.env;
	const env: Record<string, string> = {};

	for (const key of MINIMAL_HOST_ENV_KEYS) {
		const value = sourceEnv[key];
		if (value !== undefined) {
			env[key] = value;
		}
	}

	const headers = TARGET_HEADERS[options.target];

	env.NODE_ENV = 'production';
	env.APP_STAGE = 'prod';
	env.ENABLE_MOCK_SCREENS = 'false';
	env.AUTH_ACCESS_MODE = 'allowlist';
	env.BETTER_AUTH_SECRET = 'smoke-test-dummy-better-auth-secret-32-chars-minimum';
	env.PUBLIC_APP_URL = SMOKE_ORIGIN;
	env.BETTER_AUTH_URL = SMOKE_ORIGIN;
	env.HOST = '127.0.0.1';
	env.PORT = String(options.port);
	env.HOST_HEADER = headers.hostHeader;
	env.PROTOCOL_HEADER = headers.protocolHeader;

	if (options.target === 'lambda') {
		env.ARCHITECTURE_VARIANT = 'light';
		env.LIGHT_DATASTORE = 'dsql';
		env.ENABLE_E2E_PASSWORD_AUTH = 'false';
		env.AWS_LAMBDA_HTTP_ENDPOINT = `127.0.0.1:${options.port}`;
		if (headers.addressHeader) {
			env.ADDRESS_HEADER = headers.addressHeader;
		}
	} else {
		env.SHUTDOWN_TIMEOUT = '2';
		if (options.hasLightBackend) {
			env.ARCHITECTURE_VARIANT = 'light';
			env.ENABLE_E2E_PASSWORD_AUTH = 'false';
		} else {
			// Standard-only scaffolded projects have no Light stateless backend; use Better Auth's
			// in-memory SQLite store (matching Playwright E2E) so smoke:bun needs no PostgreSQL server.
			env.ARCHITECTURE_VARIANT = 'standard';
			env.ENABLE_E2E_PASSWORD_AUTH = 'true';
			env.E2E_TEST_EMAIL = 'smoke@example.test';
			env.E2E_TEST_PASSWORD = 'smoke-test-password-1234';
		}
	}

	return env;
}

export interface ValidationResult {
	ok: boolean;
	errors: string[];
}

export function checkHealthHeaders(
	headers: Headers,
	options: { expectHsts?: boolean } = {}
): ValidationResult {
	const errors: string[] = [];

	const nosniff = headers.get('x-content-type-options');
	if (nosniff !== 'nosniff') {
		errors.push(`Expected x-content-type-options="nosniff", got ${JSON.stringify(nosniff)}`);
	}

	const frameOptions = headers.get('x-frame-options');
	if (frameOptions !== 'DENY') {
		errors.push(`Expected x-frame-options="DENY", got ${JSON.stringify(frameOptions)}`);
	}

	const referrerPolicy = headers.get('referrer-policy');
	if (!referrerPolicy || referrerPolicy.trim().length === 0) {
		errors.push('Missing referrer-policy header');
	}

	const csp = headers.get('content-security-policy');
	if (!csp) {
		errors.push('Missing content-security-policy header');
	} else {
		if (!csp.includes("default-src 'self'")) {
			errors.push(`content-security-policy missing "default-src 'self'": ${csp}`);
		}
		if (!csp.includes("frame-ancestors 'none'")) {
			errors.push(`content-security-policy missing "frame-ancestors 'none'": ${csp}`);
		}
	}

	const cacheControl = headers.get('cache-control');
	if (!cacheControl?.toLowerCase().includes('no-store')) {
		errors.push(
			`Expected cache-control to include "no-store", got ${JSON.stringify(cacheControl)}`
		);
	}

	if (options.expectHsts !== false) {
		const hsts = headers.get('strict-transport-security');
		if (!hsts?.includes('max-age=')) {
			errors.push(
				`Expected strict-transport-security with max-age= (verifying PROTOCOL_HEADER=https), got ${JSON.stringify(hsts)}`
			);
		}
	}

	return { ok: errors.length === 0, errors };
}

export interface OriginCheckCase {
	name: string;
	method: 'POST';
	path: string;
	headers: Record<string, string>;
	body: string;
	expectedStatus: number;
	expectedLocation?: string;
}

export function buildOriginCheckCases(target: SmokeTarget): OriginCheckCase[] {
	const { hostHeader, protocolHeader, addressHeader } = TARGET_HEADERS[target];
	const baseProxyHeaders: Record<string, string> = {
		[hostHeader]: SMOKE_HOST,
		[protocolHeader]: 'https',
		...(addressHeader ? { [addressHeader]: SMOKE_CLIENT_IP } : {})
	};

	return [
		{
			name: `same-origin form POST (${hostHeader}=${SMOKE_HOST}, ${protocolHeader}=https)`,
			method: 'POST',
			path: '/logout',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: SMOKE_ORIGIN,
				...baseProxyHeaders
			},
			body: '',
			expectedStatus: 303,
			expectedLocation: '/login'
		},
		{
			name: `cross-origin form POST (Origin=${EVIL_ORIGIN})`,
			method: 'POST',
			path: '/logout',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: EVIL_ORIGIN,
				...baseProxyHeaders
			},
			body: '',
			expectedStatus: 403
		},
		{
			name: `header-less mismatched-host form POST (missing ${hostHeader}/${protocolHeader})`,
			method: 'POST',
			path: '/logout',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: SMOKE_ORIGIN
			},
			body: '',
			expectedStatus: 403
		},
		{
			// Without this case a missing or misnamed PROTOCOL_HEADER would go unnoticed: the adapter
			// assumes https when it finds no protocol header, so the https cases above still pass.
			name: `scheme-mismatched form POST (${protocolHeader}=http, Origin=${SMOKE_ORIGIN})`,
			method: 'POST',
			path: '/logout',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: SMOKE_ORIGIN,
				...baseProxyHeaders,
				[protocolHeader]: 'http'
			},
			body: '',
			expectedStatus: 403
		},
		{
			name: 'form POST without an Origin header',
			method: 'POST',
			path: '/logout',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				...baseProxyHeaders
			},
			body: '',
			expectedStatus: 403
		}
	];
}

export function checkShutdownResult(
	result: { code: number | null; signal: NodeJS.Signals | null; elapsedMs: number },
	budgetMs: number
): ValidationResult {
	const errors: string[] = [];
	if (result.signal !== null) {
		errors.push(
			`Process terminated by signal ${result.signal} instead of exiting cleanly with code 0.`
		);
	}
	if (result.code !== 0) {
		errors.push(`Expected exit code 0 on SIGTERM, got ${String(result.code)}.`);
	}
	if (result.elapsedMs > budgetMs) {
		errors.push(`SIGTERM shutdown took ${result.elapsedMs}ms, exceeding budget of ${budgetMs}ms.`);
	}
	return { ok: errors.length === 0, errors };
}

async function allocateFreePort(): Promise<number> {
	return await new Promise<number>((resolvePort, reject) => {
		const server = createServer();
		server.unref();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (!address || typeof address === 'string') {
				server.close(() => reject(new Error('Failed to allocate ephemeral TCP port.')));
				return;
			}
			const { port } = address;
			server.close((err) => (err ? reject(err) : resolvePort(port)));
		});
	});
}

async function waitForHealth(
	baseUrl: string,
	headers: Record<string, string>,
	child: ChildProcess,
	timeoutMs = 10_000
): Promise<Response> {
	const deadline = Date.now() + timeoutMs;
	let lastError = 'Server did not respond';

	while (Date.now() < deadline) {
		if (child.exitCode !== null || child.signalCode !== null) {
			throw new Error(
				`Server exited prematurely before becoming healthy (code=${String(child.exitCode)}, signal=${String(child.signalCode)}).`
			);
		}
		try {
			const response = await fetch(`${baseUrl}/api/health`, {
				headers,
				redirect: 'manual',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
			// Lambda Web Function entrypoint returns 503 while bootstrapping handler.js.
			if (response.status !== 503) {
				return response;
			}
			lastError = 'Server returned 503 (still bootstrapping)';
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await new Promise((r) => setTimeout(r, 50));
	}

	throw new Error(
		`Timed out after ${timeoutMs}ms waiting for ${baseUrl}/api/health (${lastError}).`
	);
}

async function sendSigtermAndMeasure(
	child: ChildProcess,
	hardTimeoutMs = 5000
): Promise<{ code: number | null; signal: NodeJS.Signals | null; elapsedMs: number }> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return { code: child.exitCode, signal: child.signalCode, elapsedMs: 0 };
	}

	const start = performance.now();
	return await new Promise((resolveExit, rejectExit) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			try {
				child.kill('SIGKILL');
			} catch {
				// ignore
			}
			rejectExit(
				new Error(`Server did not exit within ${hardTimeoutMs}ms after SIGTERM (sent SIGKILL).`)
			);
		}, hardTimeoutMs);
		timer.unref();

		child.once('exit', (code, signal) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveExit({
				code,
				signal,
				elapsedMs: Math.round(performance.now() - start)
			});
		});

		const sent = child.kill('SIGTERM');
		if (!sent) {
			clearTimeout(timer);
			settled = true;
			rejectExit(new Error('Failed to send SIGTERM to child process.'));
		}
	});
}

export async function runSmokeTest(options: CliOptions & { rootDir?: string }): Promise<void> {
	const scriptDir = dirname(fileURLToPath(import.meta.url));
	const rootDir = options.rootDir ?? resolve(scriptDir, '..');
	const { target, requireNode26 } = options;

	// 1. Verify build/package artifacts & third-party licenses file
	const artifacts = verifyArtifacts(rootDir, target);
	if (artifacts.errors.length > 0) {
		throw new Error(
			`Artifact verification failed for --target=${target}:\n- ${artifacts.errors.join('\n- ')}`
		);
	}
	console.log(`[smoke:${target}] OK artifacts & licenses (${artifacts.licensesPath})`);

	// 2. Allocate ephemeral port & choose runtime
	const port = await allocateFreePort();
	let command: string[];
	let runtimeLabel: string;
	let cwd = rootDir;
	let stageDir: string | undefined;
	if (target === 'lambda') {
		// Run what is uploaded: extract `.lambda/app.zip` outside the project, so a bare import that
		// is not inside the zip fails here (as it would on Lambda) instead of being resolved from
		// `apps/web/node_modules` or picking up `apps/web/package.json`.
		const selection = selectLambdaRuntime('index.js', { requireNode26 });
		if (selection.warning) {
			console.warn(`[smoke:${target}] WARN ${selection.warning}`);
		}
		stageDir = mkdtempSync(join(tmpdir(), 'smoke-lambda-'));
		let extracted: string[];
		try {
			extracted = extractZipArchive(readFileSync(join(rootDir, '.lambda/app.zip')), stageDir);
		} catch (error) {
			rmSync(stageDir, { recursive: true, force: true });
			throw error;
		}
		console.log(
			`[smoke:${target}] Extracted .lambda/app.zip (${extracted.length} files) to ${stageDir}`
		);
		command = selection.command;
		runtimeLabel = selection.runtimeLabel;
		cwd = stageDir;
	} else {
		// `--no-env-file`: Bun would otherwise load `apps/web/.env*` into the server process and
		// override the isolated smoke environment (e.g. a local `ORIGIN`).
		command = ['bun', '--no-env-file', './build'];
		runtimeLabel = `bun ${process.versions.bun ?? ''}`.trim();
	}

	const hasLightBackend = existsSync(join(rootDir, 'src/lib/server/light'));
	const childEnv = buildSmokeEnv({ target, port, hasLightBackend });
	const baseUrl = `http://127.0.0.1:${port}`;
	const targetHeaders = TARGET_HEADERS[target];

	const stdoutChunks: string[] = [];
	const stderrChunks: string[] = [];

	console.log(`[smoke:${target}] Starting ${command.join(' ')} on ${baseUrl} (${runtimeLabel})`);
	const child = spawn(command[0], command.slice(1), {
		cwd,
		env: childEnv,
		stdio: ['ignore', 'pipe', 'pipe']
	});

	child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk.toString('utf8')));
	child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

	try {
		// 3. Check GET /api/health + security headers
		const healthReqHeaders: Record<string, string> = {
			[targetHeaders.hostHeader]: SMOKE_HOST,
			[targetHeaders.protocolHeader]: 'https',
			...(targetHeaders.addressHeader ? { [targetHeaders.addressHeader]: SMOKE_CLIENT_IP } : {})
		};
		const healthRes = await waitForHealth(baseUrl, healthReqHeaders, child);
		const healthBodyText = await healthRes.text();
		if (healthRes.status !== 200) {
			throw new Error(`GET /api/health returned HTTP ${healthRes.status}: ${healthBodyText}`);
		}
		let healthJson: Record<string, unknown>;
		try {
			healthJson = JSON.parse(healthBodyText) as Record<string, unknown>;
		} catch {
			throw new Error(`GET /api/health did not return valid JSON: ${healthBodyText}`);
		}
		if (healthJson.status !== 'ok') {
			throw new Error(`GET /api/health returned unexpected payload: ${healthBodyText}`);
		}
		const headerCheck = checkHealthHeaders(healthRes.headers, { expectHsts: true });
		if (!headerCheck.ok) {
			throw new Error(
				`GET /api/health security header check failed:\n- ${headerCheck.errors.join('\n- ')}`
			);
		}
		console.log(`[smoke:${target}] OK GET /api/health -> 200 ${healthBodyText} + security headers`);

		// 4. Check Origin / CSRF wiring via POST /logout
		const originCases = buildOriginCheckCases(target);
		for (const testCase of originCases) {
			const res = await fetch(`${baseUrl}${testCase.path}`, {
				method: testCase.method,
				headers: testCase.headers,
				body: testCase.body,
				redirect: 'manual',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
			if (res.status !== testCase.expectedStatus) {
				const text = await res.text().catch(() => '');
				throw new Error(
					`Origin/CSRF check "${testCase.name}" failed: expected HTTP ${testCase.expectedStatus}, got ${res.status} (${text.slice(0, 200)}).`
				);
			}
			if (testCase.expectedLocation !== undefined) {
				const location = res.headers.get('location');
				if (location !== testCase.expectedLocation) {
					throw new Error(
						`Origin/CSRF check "${testCase.name}" failed: expected location="${testCase.expectedLocation}", got ${JSON.stringify(location)}.`
					);
				}
			}
			console.log(`[smoke:${target}] OK ${testCase.name} -> ${res.status}`);
		}

		// 5. Check graceful SIGTERM shutdown within budget
		const budgetMs = target === 'lambda' ? LAMBDA_SHUTDOWN_BUDGET_MS : BUN_SHUTDOWN_BUDGET_MS;
		const shutdownResult = await sendSigtermAndMeasure(child);
		const shutdownCheck = checkShutdownResult(shutdownResult, budgetMs);
		if (!shutdownCheck.ok) {
			throw new Error(
				`Graceful SIGTERM shutdown check failed:\n- ${shutdownCheck.errors.join('\n- ')}`
			);
		}
		console.log(
			`[smoke:${target}] OK SIGTERM graceful shutdown -> exit code ${shutdownResult.code} in ${shutdownResult.elapsedMs}ms (budget ${budgetMs}ms)`
		);
	} catch (error) {
		const stdout = stdoutChunks.join('').trim();
		const stderr = stderrChunks.join('').trim();
		if (stdout) {
			console.error(`[smoke:${target}] Server stdout:\n${stdout}`);
		}
		if (stderr) {
			console.error(`[smoke:${target}] Server stderr:\n${stderr}`);
		}
		throw error;
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			try {
				child.kill('SIGKILL');
			} catch {
				// Process already exited
			}
		}
		if (stageDir) {
			rmSync(stageDir, { recursive: true, force: true });
		}
	}
}

function isDirectExecution(): boolean {
	if (!process.argv[1]) return false;
	try {
		return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	}
}

if (isDirectExecution()) {
	const options = parseSmokeArgs(process.argv.slice(2));
	await runSmokeTest(options);
}
