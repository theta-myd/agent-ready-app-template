import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDsqlTokenProvider, setDsqlTokenProvider } from '#lib/server/light/aws/connection.js';
import { loadHandler, main, timeoutMs } from '../../../lambda/entry.js';
import {
	dbTokenProvider,
	LOCAL_ENDPOINT,
	listenAddress,
	type RuntimeSources,
	runtimeEnv,
	withDeadline
} from '../../../lambda/runtime-env.js';
import { type Handler, retrying, shutdown, startServer } from '../../../lambda/server.js';

function fakeSources(overrides: Partial<RuntimeSources> = {}): RuntimeSources {
	return {
		secret: vi.fn(async (id) => `secret:${id}`),
		parameter: vi.fn(async (name) => `param:${name}`),
		dsqlToken: vi.fn(async (host, role) => `token:${host}:${role}`),
		...overrides
	};
}

describe('Lambda runtime-env loader', () => {
	it('parses IPv4, hostname, IPv6, and default listen addresses', () => {
		expect(listenAddress(undefined)).toEqual({ host: '127.0.0.1', port: '3000' });
		expect(listenAddress('')).toEqual({
			host: LOCAL_ENDPOINT.split(':')[0],
			port: LOCAL_ENDPOINT.split(':')[1]
		});
		expect(listenAddress('127.0.0.1:3999')).toEqual({ host: '127.0.0.1', port: '3999' });
		expect(listenAddress('[::1]:8080')).toEqual({ host: '::1', port: '8080' });
		expect(() => listenAddress('invalid')).toThrow('host:port');
		expect(() => listenAddress('127.0.0.1:70000')).toThrow('out of range');
	});

	it('loads Secrets Manager and SSM values asynchronously and mirrors ORIGIN to PUBLIC_APP_URL and BETTER_AUTH_URL', async () => {
		const sources = fakeSources({
			parameter: vi.fn(async (name) => {
				if (name === '/app/origin') return 'https://d12345.cloudfront.net';
				if (name === '/app/cognito-client-id') return 'cognito-client-abc';
				return '';
			}),
			secret: vi.fn(async (id) => {
				if (id === 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:auth') {
					return 'super-secret-better-auth-key-32-chars';
				}
				if (id === 'app/cognito-client-secret') return 'cognito-secret-xyz';
				if (id === 'app/google-client-id') return 'google-id-123';
				if (id === 'app/google-client-secret') return 'google-secret-456';
				return '';
			})
		});

		const loaded = await runtimeEnv(
			{
				AWS_LAMBDA_HTTP_ENDPOINT: '127.0.0.1:8080',
				ORIGIN_PARAMETER: '/app/origin',
				COGNITO_CLIENT_ID_PARAMETER: '/app/cognito-client-id',
				BETTER_AUTH_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:auth',
				COGNITO_CLIENT_SECRET_ID: 'app/cognito-client-secret',
				GOOGLE_CLIENT_ID_SECRET_ID: 'app/google-client-id',
				GOOGLE_CLIENT_SECRET_ID: 'app/google-client-secret'
			},
			sources
		);

		expect(loaded).toEqual({
			HOST: '127.0.0.1',
			PORT: '8080',
			ORIGIN: 'https://d12345.cloudfront.net',
			PUBLIC_APP_URL: 'https://d12345.cloudfront.net',
			BETTER_AUTH_URL: 'https://d12345.cloudfront.net',
			COGNITO_CLIENT_ID: 'cognito-client-abc',
			BETTER_AUTH_SECRET: 'super-secret-better-auth-key-32-chars',
			COGNITO_CLIENT_SECRET: 'cognito-secret-xyz',
			GOOGLE_CLIENT_ID: 'google-id-123',
			GOOGLE_CLIENT_SECRET: 'google-secret-456'
		});
	});

	it('does not overwrite explicit PUBLIC_APP_URL or BETTER_AUTH_URL and rejects empty remote values', async () => {
		const loaded = await runtimeEnv(
			{
				ORIGIN: 'https://app.example.com',
				PUBLIC_APP_URL: 'https://custom.example.com',
				BETTER_AUTH_URL: 'https://auth.example.com'
			},
			fakeSources()
		);
		expect(loaded.ORIGIN).toBe('https://app.example.com');
		expect(loaded.PUBLIC_APP_URL).toBeUndefined();
		expect(loaded.BETTER_AUTH_URL).toBeUndefined();

		await expect(
			runtimeEnv(
				{ ORIGIN_PARAMETER: '/empty' },
				fakeSources({ parameter: vi.fn(async () => '   ') })
			)
		).rejects.toThrow('Resolved empty value for ORIGIN');
	});

	it('creates DSQL token provider only when DATABASE_AUTH=dsql and rejects embedded passwords', async () => {
		const sources = fakeSources();
		expect(dbTokenProvider({ DATABASE_AUTH: 'local' }, sources)).toBeUndefined();

		const provider = dbTokenProvider(
			{
				DATABASE_AUTH: 'dsql',
				DATABASE_URL:
					'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full'
			},
			sources
		);
		expect(provider).toBeDefined();
		expect(await provider?.()).toBe('token:cluster.dsql.ap-northeast-1.on.aws:app');

		expect(() =>
			dbTokenProvider(
				{
					DATABASE_AUTH: 'dsql',
					DATABASE_URL: 'postgres://app:pw@cluster.dsql.ap-northeast-1.on.aws:5432/postgres'
				},
				sources
			)
		).toThrow('must not contain a password');
	});

	it('enforces withDeadline timeout', async () => {
		await expect(
			withDeadline(new Promise((resolve) => setTimeout(resolve, 200)), 15, 'Bootstrap')
		).rejects.toThrow('Bootstrap timed out after 15ms.');
		expect(await withDeadline(Promise.resolve('fast'), 100, 'Bootstrap')).toBe('fast');
	});
});

describe('Lambda entry HTTP startup, 503 retry, and SIGTERM shutdown', () => {
	afterEach(() => {
		setDsqlTokenProvider(undefined);
	});

	it('parses optional HTTP timeout seconds', () => {
		expect(timeoutMs({}, 'KEEP_ALIVE_TIMEOUT')).toBeUndefined();
		expect(timeoutMs({ KEEP_ALIVE_TIMEOUT: '5' }, 'KEEP_ALIVE_TIMEOUT')).toBe(5000);
		expect(() => timeoutMs({ KEEP_ALIVE_TIMEOUT: '-1' }, 'KEEP_ALIVE_TIMEOUT')).toThrow(
			'non-negative'
		);
	});

	it('loads handler, registers DSQL token provider, and exits on import failure', async () => {
		const env: Record<string, string | undefined> = {
			AWS_LAMBDA_FUNCTION_NAME: 'my-web-fn',
			ORIGIN_PARAMETER: '/app/origin',
			DATABASE_AUTH: 'dsql',
			DATABASE_URL:
				'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full'
		};
		const sources = fakeSources({
			parameter: vi.fn(async () => 'https://example.cloudfront.net')
		});
		const fakeHandler: Handler = (_req, res) => {
			res.end('ok');
		};
		const exit = vi.fn();

		const loaded = await loadHandler({
			env,
			sources,
			importHandler: async () => fakeHandler,
			exit
		});

		expect(loaded).toBe(fakeHandler);
		expect(env.PUBLIC_APP_URL).toBe('https://example.cloudfront.net');
		expect(await getDsqlTokenProvider()?.()).toBe('token:cluster.dsql.ap-northeast-1.on.aws:app');
		expect(exit).not.toHaveBeenCalled();

		const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(
			loadHandler({
				env: { ORIGIN: 'https://example.com' },
				sources,
				importHandler: async () => {
					throw new Error('broken module');
				},
				exit
			})
		).rejects.toThrow('broken module');
		expect(exit).toHaveBeenCalledWith(1);
		consoleSpy.mockRestore();
	});

	it('serves 503 while bootstrap fails and automatically recovers to 200 after retry', async () => {
		let attempt = 0;
		const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const ready = retrying<Handler>(
			async () => {
				attempt += 1;
				if (attempt === 1) {
					throw new Error('SSM throttled');
				}
				return (_req, res) => {
					res.writeHead(200, { 'content-type': 'application/json' });
					res.end(JSON.stringify({ status: 'ok' }));
				};
			},
			{
				retryAfterMs: 30,
				maxAttempts: 5,
				onFailure: () => {},
				onGiveUp: () => {}
			}
		);

		const server = startServer({
			ready,
			host: '127.0.0.1',
			port: 0,
			registerSignal: false
		});

		await new Promise<void>((resolve) => server.once('listening', resolve));
		const port = (server.address() as AddressInfo).port;

		try {
			const first = await fetch(`http://127.0.0.1:${port}/api/health`);
			expect(first.status).toBe(503);
			expect(first.headers.get('retry-after')).toBe('1');
			expect(first.headers.get('cache-control')).toBe('no-store');

			// Wait for the retry timer to re-run bootstrap and succeed
			await new Promise((resolve) => setTimeout(resolve, 80));

			const second = await fetch(`http://127.0.0.1:${port}/api/health`);
			expect(second.status).toBe(200);
			expect(await second.json()).toEqual({ status: 'ok' });
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			consoleLogSpy.mockRestore();
			consoleErrSpy.mockRestore();
		}
	});

	it('binds via main() and shuts down cleanly within SHUTDOWN_MS emitting sveltekit:shutdown once', async () => {
		const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const env: Record<string, string | undefined> = {
			AWS_LAMBDA_HTTP_ENDPOINT: '127.0.0.1:0'
		};

		// Listen on an ephemeral port using startServer directly since listenAddress validates >= 1
		const server = startServer({
			ready: async () => (_req, res) => {
				res.end('alive');
			},
			host: '127.0.0.1',
			port: 0,
			registerSignal: false
		});
		await new Promise<void>((resolve) => server.once('listening', resolve));
		const ephemeralPort = (server.address() as AddressInfo).port;
		await new Promise<void>((resolve) => server.close(() => resolve()));

		env.AWS_LAMBDA_HTTP_ENDPOINT = `127.0.0.1:${ephemeralPort}`;
		const { server: runningServer } = main({
			env,
			sources: fakeSources(),
			importHandler: async () => (_req, res) => {
				res.writeHead(200);
				res.end('ok');
			},
			exit: vi.fn(),
			registerSignal: false
		});

		await new Promise<void>((resolve) => runningServer.once('listening', resolve));
		const res = await fetch(`http://127.0.0.1:${ephemeralPort}/`);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('ok');

		const emit = vi.fn();
		const exit = vi.fn();
		shutdown(runningServer, { emit, exit, shutdownMs: 40 });
		await new Promise((resolve) => setTimeout(resolve, 80));

		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit).toHaveBeenCalledWith('SIGTERM');
		expect(exit).toHaveBeenCalledWith(0);
		consoleLogSpy.mockRestore();
	});
});
