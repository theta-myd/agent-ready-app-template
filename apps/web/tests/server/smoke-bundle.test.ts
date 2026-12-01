import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
	buildOriginCheckCases,
	buildSmokeEnv,
	checkHealthHeaders,
	checkShutdownResult,
	EVIL_ORIGIN,
	extractZipArchive,
	LAMBDA_SHUTDOWN_BUDGET_MS,
	LICENSES_BANNER,
	listZipEntries,
	parseNodeMajorVersion,
	parseSmokeArgs,
	SMOKE_HOST,
	SMOKE_ORIGIN,
	selectLambdaRuntime,
	verifyArtifacts
} from '../../scripts/smoke-bundle.js';

type ZipFixtureEntry = string | { name: string; content: string; deflate?: boolean };

/**
 * Builds a minimal valid ZIP buffer. A plain filename becomes an empty stored entry; an object
 * entry carries content, stored by default or deflated with `deflate: true`.
 */
function makeMinimalZip(entries: ZipFixtureEntry[]): Uint8Array {
	const encoder = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let localOffset = 0;

	for (const entry of entries) {
		const name = typeof entry === 'string' ? entry : entry.name;
		const content = encoder.encode(typeof entry === 'string' ? '' : entry.content);
		const deflate = typeof entry !== 'string' && entry.deflate === true;
		const data = deflate ? new Uint8Array(deflateRawSync(content)) : content;
		const method = deflate ? 8 : 0;

		const nameBytes = encoder.encode(name);
		const local = new Uint8Array(30 + nameBytes.length + data.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(8, method, true);
		lv.setUint32(18, data.length, true);
		lv.setUint32(22, content.length, true);
		lv.setUint16(26, nameBytes.length, true);
		local.set(nameBytes, 30);
		local.set(data, 30 + nameBytes.length);
		localParts.push(local);

		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(10, method, true);
		cv.setUint32(20, data.length, true);
		cv.setUint32(24, content.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint32(42, localOffset, true);
		central.set(nameBytes, 46);
		centralParts.push(central);

		localOffset += local.length;
	}

	const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, localOffset, true);

	const total = localOffset + centralSize + eocd.length;
	const out = new Uint8Array(total);
	let cursor = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, cursor);
		cursor += part.length;
	}
	return out;
}

describe('smoke-bundle CLI parsing and runtime selection', () => {
	it('parses --target and --require-node24 flags and rejects invalid inputs', () => {
		expect(parseSmokeArgs([])).toEqual({ target: 'lambda', requireNode24: false });
		expect(parseSmokeArgs(['--target=bun'])).toEqual({ target: 'bun', requireNode24: false });
		expect(parseSmokeArgs(['--', '--target', 'lambda', '--require-node24'])).toEqual({
			target: 'lambda',
			requireNode24: true
		});
		expect(() => parseSmokeArgs(['--target=cloudflare'])).toThrow('Unsupported --target');
		expect(() => parseSmokeArgs(['--unknown'])).toThrow('Unknown argument');
	});

	it('parses Node.js major versions and selects Node >= 24 when available', () => {
		expect(parseNodeMajorVersion('v24.3.0')).toBe(24);
		expect(parseNodeMajorVersion('v26.13.0\n')).toBe(26);
		expect(parseNodeMajorVersion('22.14.0')).toBe(22);
		expect(parseNodeMajorVersion('invalid')).toBeNull();
		expect(parseNodeMajorVersion(null)).toBeNull();

		const node24 = selectLambdaRuntime('/app/.lambda/package/index.js', {
			probeNodeVersion: () => 'v24.1.0'
		});
		expect(node24).toEqual({
			command: ['node', '/app/.lambda/package/index.js'],
			runtimeLabel: 'node v24.1.0',
			isNode24Plus: true
		});

		const fallback = selectLambdaRuntime('/app/.lambda/package/index.js', {
			probeNodeVersion: () => 'v20.18.0',
			bunExecutable: 'bun'
		});
		expect(fallback.isNode24Plus).toBe(false);
		expect(fallback.command).toEqual(['bun', '/app/.lambda/package/index.js']);
		expect(fallback.warning).toContain('v20.18.0');

		expect(() =>
			selectLambdaRuntime('/app/.lambda/package/index.js', {
				requireNode24: true,
				probeNodeVersion: () => 'v22.0.0'
			})
		).toThrow('Node.js >= 24 is required');

		expect(() =>
			selectLambdaRuntime('/app/.lambda/package/index.js', {
				requireNode24: true,
				probeNodeVersion: () => null
			})
		).toThrow('not found on PATH');
	});
});

describe('smoke-bundle environment, header, origin, artifact, and shutdown checks', () => {
	it('builds isolated Lambda and Bun environments without leaking AWS credentials or ORIGIN', () => {
		const noisyBaseEnv = {
			PATH: '/usr/bin',
			AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
			AWS_SECRET_ACCESS_KEY: 'secret',
			ORIGIN: 'https://should-not-leak.example',
			BETTER_AUTH_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:x',
			ORIGIN_PARAMETER: '/app/origin'
		};

		const lambdaEnv = buildSmokeEnv({
			target: 'lambda',
			port: 43210,
			hasLightBackend: true,
			baseEnv: noisyBaseEnv
		});
		expect(lambdaEnv.PATH).toBe('/usr/bin');
		expect(lambdaEnv.AWS_ACCESS_KEY_ID).toBeUndefined();
		expect(lambdaEnv.ORIGIN).toBeUndefined();
		expect(lambdaEnv.BETTER_AUTH_SECRET_ARN).toBeUndefined();
		expect(lambdaEnv.ORIGIN_PARAMETER).toBeUndefined();
		expect(lambdaEnv.AWS_LAMBDA_HTTP_ENDPOINT).toBe('127.0.0.1:43210');
		expect(lambdaEnv.HOST_HEADER).toBe('x-viewer-host');
		expect(lambdaEnv.PROTOCOL_HEADER).toBe('x-viewer-proto');
		expect(lambdaEnv.ADDRESS_HEADER).toBe('x-client-ip');
		expect(lambdaEnv.LIGHT_DATASTORE).toBe('dsql');
		expect(lambdaEnv.ENABLE_E2E_PASSWORD_AUTH).toBe('false');
		expect(lambdaEnv.ENABLE_MOCK_SCREENS).toBe('false');

		const bunStdEnv = buildSmokeEnv({
			target: 'bun',
			port: 43211,
			hasLightBackend: false,
			baseEnv: noisyBaseEnv
		});
		expect(bunStdEnv.HOST_HEADER).toBe('x-forwarded-host');
		expect(bunStdEnv.PROTOCOL_HEADER).toBe('x-forwarded-proto');
		expect(bunStdEnv.ARCHITECTURE_VARIANT).toBe('standard');
		expect(bunStdEnv.ENABLE_E2E_PASSWORD_AUTH).toBe('true');
		expect(bunStdEnv.ORIGIN).toBeUndefined();
	});

	it('validates /api/health security headers and reports missing/invalid headers', () => {
		const validHeaders = new Headers({
			'x-content-type-options': 'nosniff',
			'x-frame-options': 'DENY',
			'referrer-policy': 'strict-origin-when-cross-origin',
			'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
			'cache-control': 'no-store',
			'strict-transport-security': 'max-age=31536000; includeSubDomains'
		});
		expect(checkHealthHeaders(validHeaders)).toEqual({ ok: true, errors: [] });

		const invalidHeaders = new Headers({
			'x-content-type-options': 'wrong',
			'x-frame-options': 'SAMEORIGIN',
			'content-security-policy': "script-src 'unsafe-eval'"
		});
		const result = checkHealthHeaders(invalidHeaders);
		expect(result.ok).toBe(false);
		expect(result.errors.length).toBeGreaterThanOrEqual(5);
	});

	it('builds same-origin, cross-origin, header-less, scheme-mismatched, and Origin-less CSRF check cases for both targets', () => {
		const lambdaCases = buildOriginCheckCases('lambda');
		expect(lambdaCases).toHaveLength(5);
		expect(lambdaCases[0]).toMatchObject({
			path: '/logout',
			expectedStatus: 303,
			expectedLocation: '/login'
		});
		expect(lambdaCases[0].headers['x-viewer-host']).toBe(SMOKE_HOST);
		expect(lambdaCases[0].headers['x-viewer-proto']).toBe('https');
		expect(lambdaCases[0].headers.origin).toBe(SMOKE_ORIGIN);
		expect(lambdaCases[1].headers.origin).toBe(EVIL_ORIGIN);
		expect(lambdaCases[1].expectedStatus).toBe(403);
		expect(lambdaCases[2].headers['x-viewer-host']).toBeUndefined();
		expect(lambdaCases[2].headers['x-viewer-proto']).toBeUndefined();
		expect(lambdaCases[2].headers.origin).toBe(SMOKE_ORIGIN);
		expect(lambdaCases[2].expectedStatus).toBe(403);
		// Only the scheme differs from the accepted case, so it fails if PROTOCOL_HEADER is ignored.
		expect(lambdaCases[3].headers).toEqual({ ...lambdaCases[0].headers, 'x-viewer-proto': 'http' });
		expect(lambdaCases[3].expectedStatus).toBe(403);
		// Only the Origin header is missing from the accepted case.
		const { origin: _origin, ...withoutOrigin } = lambdaCases[0].headers;
		expect(lambdaCases[4].headers).toEqual(withoutOrigin);
		expect(lambdaCases[4].expectedStatus).toBe(403);

		const bunCases = buildOriginCheckCases('bun');
		expect(bunCases).toHaveLength(5);
		expect(bunCases[0].headers['x-forwarded-host']).toBe(SMOKE_HOST);
		expect(bunCases[0].headers['x-forwarded-proto']).toBe('https');
		expect(bunCases[2].headers['x-forwarded-host']).toBeUndefined();
		expect(bunCases[3].headers['x-forwarded-proto']).toBe('http');
		expect(bunCases[4].headers.origin).toBeUndefined();
	});

	it('reads ZIP entries and verifies Lambda & Bun artifacts', () => {
		const zipBytes = makeMinimalZip([
			'index.js',
			'job.js',
			'package.json',
			'build/handler.js',
			'build/licenses.txt'
		]);
		expect(listZipEntries(zipBytes)).toEqual([
			'index.js',
			'job.js',
			'package.json',
			'build/handler.js',
			'build/licenses.txt'
		]);

		const tempDir = mkdtempSync(join(tmpdir(), 'smoke-bundle-test-'));
		try {
			mkdirSync(join(tempDir, '.lambda/package/build'), { recursive: true });
			writeFileSync(join(tempDir, '.lambda/package/index.js'), 'export {};\n');
			writeFileSync(join(tempDir, '.lambda/package/job.js'), 'export {};\n');
			writeFileSync(join(tempDir, '.lambda/package/package.json'), '{ "type": "module" }\n');
			writeFileSync(join(tempDir, '.lambda/package/build/handler.js'), 'export {};\n');
			writeFileSync(
				join(tempDir, '.lambda/package/build/licenses.txt'),
				`${LICENSES_BANNER}\nPackage: svelte@5.0.0\n`
			);
			writeFileSync(join(tempDir, '.lambda/app.zip'), zipBytes);

			expect(verifyArtifacts(tempDir, 'lambda').errors).toEqual([]);

			// Corrupt zip missing build/licenses.txt
			writeFileSync(
				join(tempDir, '.lambda/app.zip'),
				makeMinimalZip(['index.js', 'job.js', 'build/handler.js'])
			);
			const missingInZip = verifyArtifacts(tempDir, 'lambda');
			expect(missingInZip.errors).toContain(
				'Lambda deployment zip (.lambda/app.zip) is missing entry "build/licenses.txt".'
			);
			// Without package.json ({"type":"module"}) the entrypoints are not loaded as ESM on Lambda.
			expect(missingInZip.errors).toContain(
				'Lambda deployment zip (.lambda/app.zip) is missing entry "package.json".'
			);

			rmSync(join(tempDir, '.lambda/package/package.json'));
			expect(verifyArtifacts(tempDir, 'lambda').errors).toContain(
				'Missing required artifact: .lambda/package/package.json'
			);
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it('extracts stored and deflated ZIP entries and refuses names outside the destination', () => {
		const tempDir = mkdtempSync(join(tmpdir(), 'smoke-bundle-extract-'));
		try {
			const dest = join(tempDir, 'out');
			const longText = 'export const value = 1;\n'.repeat(200);
			const extracted = extractZipArchive(
				makeMinimalZip([
					'build/',
					{ name: 'package.json', content: '{ "type": "module" }\n' },
					{ name: 'index.js', content: longText, deflate: true },
					{ name: 'build/server/chunks/a.js', content: 'export {};\n', deflate: true }
				]),
				dest
			);
			expect(extracted).toEqual(['package.json', 'index.js', 'build/server/chunks/a.js']);
			expect(readFileSync(join(dest, 'package.json'), 'utf8')).toBe('{ "type": "module" }\n');
			expect(readFileSync(join(dest, 'index.js'), 'utf8')).toBe(longText);
			expect(readFileSync(join(dest, 'build/server/chunks/a.js'), 'utf8')).toBe('export {};\n');

			for (const name of ['../escaped.js', 'build/../../escaped.js', '/abs/escaped.js']) {
				expect(() =>
					extractZipArchive(makeMinimalZip([{ name, content: 'x' }]), join(tempDir, 'unsafe'))
				).toThrow('Refusing to extract unsafe ZIP entry name');
			}
			expect(existsSync(join(tempDir, 'escaped.js'))).toBe(false);
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it('validates SIGTERM shutdown exit code, signal, and latency budget', () => {
		expect(
			checkShutdownResult({ code: 0, signal: null, elapsedMs: 35 }, LAMBDA_SHUTDOWN_BUDGET_MS)
		).toEqual({ ok: true, errors: [] });

		const tooSlow = checkShutdownResult(
			{ code: 0, signal: null, elapsedMs: LAMBDA_SHUTDOWN_BUDGET_MS + 1 },
			LAMBDA_SHUTDOWN_BUDGET_MS
		);
		expect(tooSlow.ok).toBe(false);
		expect(tooSlow.errors[0]).toContain('exceeding budget');

		const killed = checkShutdownResult(
			{ code: null, signal: 'SIGKILL', elapsedMs: 100 },
			LAMBDA_SHUTDOWN_BUDGET_MS
		);
		expect(killed.ok).toBe(false);
		expect(killed.errors.length).toBe(2);
	});
});
