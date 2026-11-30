import type { Sql } from 'postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '#lib/server/env.js';
import {
	getAwsLightConfig,
	getDsqlStatus,
	parseDsqlConnectionUrl,
	resolveLightDatastoreProvider
} from '#lib/server/light/aws/config.js';
import {
	buildPostgresConnection,
	DSQL_IDLE_TIMEOUT_SECONDS,
	dsqlMaxLifetimeSeconds,
	getDsqlTokenProvider,
	isLocalDbTarget,
	setDsqlTokenProvider,
	tlsProblem
} from '#lib/server/light/aws/connection.js';
import {
	createTodo,
	DsqlUnavailableError,
	deleteTodo,
	formatDsqlError,
	getDsqlClient,
	isValidDsqlTodoId,
	listTodos,
	toggleTodo,
	updateTodoTitle
} from '#lib/server/light/aws/dsql.js';
import {
	connectionLoss,
	isSerializationFailure,
	RETRY_DEFAULTS,
	SERIALIZATION_FAILURE,
	withSerializationRetry
} from '#lib/server/light/aws/retry.js';
import { lightBackend } from '#lib/server/light/index.js';

function baseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
	return {
		architectureVariant: 'light',
		appUrl: 'http://localhost:5173',
		betterAuthUrl: 'http://localhost:5173',
		betterAuthSecret: 'a'.repeat(32),
		betterAuthSecretConfigured: true,
		googleClientId: '',
		googleClientSecret: '',
		googleOAuthConfigured: false,
		authAccessMode: 'allowlist',
		allowedEmails: [],
		allowedDomains: [],
		enableE2ePasswordAuth: false,
		e2eTestEmail: 'e2e@example.com',
		e2eTestPassword: '',
		googleCloudProject: '',
		firestoreEmulatorHost: '',
		authDatabaseUrl: '',
		authDatabaseConfigured: false,
		apiBaseUrl: '',
		apiConfigured: false,
		apiAudience: '',
		internalApiJwtSecret: 'b'.repeat(32),
		internalApiJwtSecretConfigured: true,
		...overrides
	};
}

interface QueryCapture {
	text: string;
	values: unknown[];
}

function createFakeSql(responder: (query: QueryCapture) => unknown | Promise<unknown>): {
	sql: Sql;
	queries: QueryCapture[];
} {
	const queries: QueryCapture[] = [];
	const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
		const query: QueryCapture = {
			text: strings.join('$?').replace(/\s+/g, ' ').trim(),
			values
		};
		queries.push(query);
		return Promise.resolve(responder(query));
	};
	return { sql: fn as unknown as Sql, queries };
}

describe('AWS Light Aurora DSQL config & provider resolution', () => {
	it('respects explicit LIGHT_DATASTORE overrides', () => {
		const gcpCfg = baseConfig({ googleCloudProject: 'my-gcp-project' });
		expect(resolveLightDatastoreProvider(gcpCfg, { LIGHT_DATASTORE: 'dsql' })).toBe('dsql');
		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				LIGHT_DATASTORE: 'firestore',
				DATABASE_AUTH: 'dsql',
				DATABASE_URL: 'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres'
			})
		).toBe('firestore');
	});

	it('auto-detects dsql when DATABASE_AUTH=dsql or when DATABASE_URL is set without Firestore', () => {
		expect(
			resolveLightDatastoreProvider(baseConfig({ googleCloudProject: 'real-gcp' }), {
				DATABASE_AUTH: 'dsql'
			})
		).toBe('dsql');

		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/postgres'
			})
		).toBe('dsql');

		expect(
			resolveLightDatastoreProvider(baseConfig({ firestoreEmulatorHost: 'localhost:8080' }), {
				DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/postgres'
			})
		).toBe('firestore');
	});

	it('reports cloud, local emulator, and unconfigured DSQL statuses accurately', () => {
		expect(getDsqlStatus({})).toEqual({
			provider: 'dsql',
			mode: 'unconfigured',
			projectId: 'not-set',
			emulatorHost: null
		});

		expect(
			getDsqlStatus({
				DATABASE_URL: 'postgres://postgres:CHANGE_ME@localhost:5432/postgres'
			})
		).toEqual({
			provider: 'dsql',
			mode: 'unconfigured',
			projectId: 'not-set',
			emulatorHost: null
		});

		expect(
			getDsqlStatus({
				DATABASE_URL:
					'postgres://app@abc123.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full',
				DATABASE_AUTH: 'dsql'
			})
		).toEqual({
			provider: 'dsql',
			mode: 'cloud',
			projectId: 'abc123.dsql.ap-northeast-1.on.aws',
			emulatorHost: null
		});

		expect(
			getDsqlStatus({
				DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
				DATABASE_AUTH: 'local'
			})
		).toEqual({
			provider: 'dsql',
			mode: 'emulator',
			projectId: 'aurora-dsql-local',
			emulatorHost: '127.0.0.1:5432'
		});
	});

	it('parses and validates PostgreSQL connection URLs', () => {
		expect(
			parseDsqlConnectionUrl(
				'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full'
			)
		).toEqual({
			hostname: 'cluster.dsql.ap-northeast-1.on.aws',
			port: 5432,
			username: 'app',
			password: '',
			database: 'postgres',
			sslmode: 'verify-full'
		});

		expect(() => parseDsqlConnectionUrl('not-a-url')).toThrow('valid PostgreSQL connection URL');
		expect(() => parseDsqlConnectionUrl('http://localhost:5432/postgres')).toThrow(
			'postgres:// or postgresql://'
		);
	});
});

describe('Aurora DSQL OCC 40001 retry & reconnect policy', () => {
	it('detects SQLSTATE 40001 directly and through nested causes', () => {
		expect(isSerializationFailure({ code: SERIALIZATION_FAILURE })).toBe(true);
		expect(
			isSerializationFailure(
				new Error('wrapped', { cause: Object.assign(new Error('occ'), { code: '40001' }) })
			)
		).toBe(true);
		expect(isSerializationFailure({ code: '23505' })).toBe(false);
	});

	it('classifies connect vs lost connection error codes', () => {
		expect(connectionLoss({ code: 'ECONNREFUSED' })).toBe('connect');
		expect(connectionLoss({ code: 'CONNECT_TIMEOUT' })).toBe('connect');
		expect(connectionLoss({ code: '57P03' })).toBe('connect');
		expect(connectionLoss({ code: 'CONNECTION_CLOSED' })).toBe('lost');
		expect(connectionLoss({ code: 'ECONNRESET' })).toBe('lost');
		expect(connectionLoss({ code: '57P01' })).toBe('lost');
		expect(connectionLoss({ code: 'CONNECTION_ENDED' })).toBeUndefined();
	});

	it('retries SQLSTATE 40001 with bounded exponential backoff and equal jitter', async () => {
		const delays: number[] = [];
		let attempts = 0;
		const result = await withSerializationRetry(
			async () => {
				attempts += 1;
				if (attempts <= 3) {
					throw Object.assign(new Error('OC000 conflict'), { code: '40001' });
				}
				return 'ok';
			},
			{
				maxRetries: RETRY_DEFAULTS.maxRetries,
				baseDelayMs: 50,
				maxDelayMs: 120,
				random: () => 0.5,
				sleep: async (ms) => {
					delays.push(ms);
				}
			}
		);

		expect(result).toBe('ok');
		expect(attempts).toBe(4);
		// 50 * 0.75 = 37.5, 100 * 0.75 = 75, min(200 * 0.75, 120) = 120
		expect(delays).toEqual([37.5, 75, 120]);
	});

	it('throws after exhausting maxRetries on SQLSTATE 40001 and never retries non-40001 errors', async () => {
		let occCalls = 0;
		await expect(
			withSerializationRetry(
				async () => {
					occCalls += 1;
					throw Object.assign(new Error('still conflicting'), { code: '40001' });
				},
				{ maxRetries: 2, sleep: async () => {} }
			)
		).rejects.toThrow('still conflicting');
		expect(occCalls).toBe(3);

		let uniqueCalls = 0;
		await expect(
			withSerializationRetry(async () => {
				uniqueCalls += 1;
				throw Object.assign(new Error('duplicate key'), { code: '23505' });
			})
		).rejects.toThrow('duplicate key');
		expect(uniqueCalls).toBe(1);
	});

	it('retries connect loss once for writes, and lost connection once only for readOnly calls', async () => {
		let writeConnectCalls = 0;
		const writeResult = await withSerializationRetry(async () => {
			writeConnectCalls += 1;
			if (writeConnectCalls === 1) {
				throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
			}
			return 'written';
		});
		expect(writeResult).toBe('written');
		expect(writeConnectCalls).toBe(2);

		let writeLostCalls = 0;
		await expect(
			withSerializationRetry(async () => {
				writeLostCalls += 1;
				throw Object.assign(new Error('socket dropped'), { code: 'CONNECTION_CLOSED' });
			})
		).rejects.toThrow('socket dropped');
		expect(writeLostCalls).toBe(1);

		let readLostCalls = 0;
		const readResult = await withSerializationRetry(
			async () => {
				readLostCalls += 1;
				if (readLostCalls === 1) {
					throw Object.assign(new Error('socket dropped'), { code: 'CONNECTION_CLOSED' });
				}
				return ['row'];
			},
			{ readOnly: true }
		);
		expect(readResult).toEqual(['row']);
		expect(readLostCalls).toBe(2);
	});
});

describe('Aurora DSQL connection options & TLS guardrails', () => {
	afterEach(() => {
		setDsqlTokenProvider(undefined);
	});

	it('keeps max_lifetime strictly between 30 and 50 minutes (under 60m DSQL cap) and idle_timeout=300', () => {
		expect(dsqlMaxLifetimeSeconds(() => 0)).toBe(1800);
		expect(dsqlMaxLifetimeSeconds(() => 0.5)).toBe(2400);
		expect(dsqlMaxLifetimeSeconds(() => 1)).toBe(3000);
		expect(DSQL_IDLE_TIMEOUT_SECONDS).toBe(300);
	});

	it('enforces verify-full TLS and IAM token provider in DATABASE_AUTH=dsql mode', async () => {
		const tokenFn = vi.fn(async () => 'iam-signed-token');
		setDsqlTokenProvider(tokenFn);
		expect(getDsqlTokenProvider()).toBe(tokenFn);

		const cfg = getAwsLightConfig({
			DATABASE_URL:
				'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full',
			DATABASE_AUTH: 'dsql',
			AWS_REGION: 'ap-northeast-1'
		});
		const built = buildPostgresConnection(cfg);
		expect(built.mode).toBe('dsql');
		if (built.mode === 'dsql') {
			expect(built.options.ssl).toBe('verify-full');
			expect(built.options.idle_timeout).toBe(300);
			expect(built.options.username).toBe('app');
			expect(built.options.host).toBe('cluster.dsql.ap-northeast-1.on.aws');
			const lifetime =
				typeof built.options.max_lifetime === 'function'
					? built.options.max_lifetime()
					: built.options.max_lifetime;
			expect(lifetime).toBeGreaterThanOrEqual(1800);
			expect(lifetime).toBeLessThanOrEqual(3000);
			expect(typeof built.options.password).toBe('function');
			if (typeof built.options.password === 'function') {
				expect(await built.options.password()).toBe('iam-signed-token');
			}
		}

		// Reject embedded passwords or insecure sslmode in DSQL mode
		expect(() =>
			buildPostgresConnection(
				getAwsLightConfig({
					DATABASE_URL: 'postgres://app:secret@cluster.dsql.ap-northeast-1.on.aws:5432/postgres',
					DATABASE_AUTH: 'dsql'
				})
			)
		).toThrow('must not embed a password');

		expect(() =>
			buildPostgresConnection(
				getAwsLightConfig({
					DATABASE_URL:
						'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=require',
					DATABASE_AUTH: 'dsql'
				})
			)
		).toThrow('sslmode=verify-full');
	});

	it('allows local loopback plaintext PostgreSQL while rejecting non-local plaintext or weak sslmodes', () => {
		expect(isLocalDbTarget({ host: ['127.0.0.1'] })).toBe(true);
		expect(isLocalDbTarget({ host: ['localhost'] })).toBe(true);
		expect(isLocalDbTarget({ host: ['db.internal.example'] })).toBe(false);

		expect(tlsProblem(null, { auth: 'local', target: { host: ['127.0.0.1'] } })).toBeUndefined();
		expect(
			tlsProblem(null, { auth: 'local', stage: 'prod', target: { host: ['127.0.0.1'] } })
		).toContain('Plaintext DB connections are disallowed');
		expect(tlsProblem(null, { auth: 'local', target: { host: ['remote.db.example'] } })).toContain(
			'only allowed for local loopback'
		);
		expect(
			tlsProblem('require', { auth: 'local', target: { host: ['remote.db.example'] } })
		).toContain('Unsupported or insecure sslmode');
		expect(
			tlsProblem('verify-full', { auth: 'dsql', target: { host: ['cluster.dsql.aws'] } })
		).toBeUndefined();
		expect(
			tlsProblem({ rejectUnauthorized: false }, { auth: 'local', target: { host: ['x'] } })
		).toContain('must verify both certificate and hostname');
	});
});

describe('Aurora DSQL Todo CRUD & lightBackend dispatch', () => {
	const originalEnv = { ...process.env };

	beforeEach(() => {
		process.env = { ...originalEnv };
	});

	afterEach(() => {
		process.env = { ...originalEnv };
	});

	it('validates UUID task IDs and throws DsqlUnavailableError when unconfigured', async () => {
		const validId = '550e8400-e29b-41d4-a716-446655440000';
		expect(isValidDsqlTodoId(validId)).toBe(true);
		expect(isValidDsqlTodoId('not-a-uuid')).toBe(false);
		expect(isValidDsqlTodoId('')).toBe(false);

		expect(() => getDsqlClient({})).toThrow(DsqlUnavailableError);

		const { sql } = createFakeSql(() => []);
		await expect(toggleTodo('user-1', 'bad-id', true, {}, sql)).rejects.toThrow('Invalid task id.');
		await expect(updateTodoTitle('user-1', 'bad-id', 'x', {}, sql)).rejects.toThrow(
			'Invalid task id.'
		);
		await expect(deleteTodo('user-1', 'bad-id', {}, sql)).rejects.toThrow('Invalid task id.');
	});

	it('executes parameterized SQL for list, create, toggle, update, and delete', async () => {
		const createdAt = new Date('2026-11-29T00:00:00.000Z');
		const validId = '550e8400-e29b-41d4-a716-446655440000';
		const { sql, queries } = createFakeSql((q) => {
			if (q.text.startsWith('SELECT')) {
				return [
					{
						id: validId,
						title: 'Ship AWS Light',
						completed: false,
						created_at: createdAt,
						updated_at: createdAt
					}
				];
			}
			return [];
		});

		const listed = await listTodos('user-1', {}, sql);
		expect(listed).toEqual([
			{
				id: validId,
				title: 'Ship AWS Light',
				completed: false,
				createdAt: '2026-11-29T00:00:00.000Z',
				updatedAt: '2026-11-29T00:00:00.000Z'
			}
		]);
		expect(queries[0]?.values).toEqual(['user-1']);

		const created = await createTodo('user-1', 'New Task', {}, sql);
		expect(isValidDsqlTodoId(created.id)).toBe(true);
		expect(created.title).toBe('New Task');
		expect(created.completed).toBe(false);
		expect(queries[1]?.text).toContain('INSERT INTO public.todos');
		expect(queries[1]?.values[1]).toBe('user-1');
		expect(queries[1]?.values[2]).toBe('New Task');

		await toggleTodo('user-1', validId, true, {}, sql);
		expect(queries[2]?.text).toContain('UPDATE public.todos SET completed =');
		expect(queries[2]?.values[0]).toBe(true);
		expect(queries[2]?.values[2]).toBe(validId);
		expect(queries[2]?.values[3]).toBe('user-1');

		await updateTodoTitle('user-1', validId, 'Renamed Task', {}, sql);
		expect(queries[3]?.text).toContain('UPDATE public.todos SET title =');
		expect(queries[3]?.values[0]).toBe('Renamed Task');

		await deleteTodo('user-1', validId, {}, sql);
		expect(queries[4]?.text).toContain('DELETE FROM public.todos WHERE id =');
		expect(queries[4]?.values).toEqual([validId, 'user-1']);
	});

	it('retries CRUD writes transparently on Aurora DSQL OCC 40001 conflict', async () => {
		let attempts = 0;
		const { sql } = createFakeSql(() => {
			attempts += 1;
			if (attempts === 1) {
				throw Object.assign(new Error('OC001 schema version mismatch'), { code: '40001' });
			}
			return [];
		});

		const item = await createTodo('user-occ', 'Retry me', {}, sql);
		expect(item.title).toBe('Retry me');
		expect(attempts).toBe(2);
	});

	it('dispatches lightBackend health, status, and sanitized errors to DSQL while staying stateless', async () => {
		process.env.LIGHT_DATASTORE = 'dsql';
		process.env.DATABASE_AUTH = 'dsql';
		process.env.DATABASE_URL =
			'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full';

		const cfg = baseConfig();
		expect(lightBackend.authMode).toBe('stateless');
		expect(await lightBackend.createAuthSessionStore(cfg)).toEqual({
			authMode: 'stateless',
			cookieCacheEnabled: true
		});
		expect(lightBackend.getHealth(cfg)).toEqual({
			status: 'ok',
			architecture: 'light',
			firestore: 'cloud'
		});
		expect(lightBackend.getLightDatastoreStatus(cfg)).toEqual({
			provider: 'dsql',
			mode: 'cloud',
			projectId: 'cluster.dsql.ap-northeast-1.on.aws',
			emulatorHost: null
		});

		const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const cloudErr = lightBackend.formatError(new Error('IAM token expired internal'), cfg);
		expect(cloudErr).toBe('Aurora DSQL request failed. Please try again later.');
		expect(cloudErr).not.toContain('IAM token');
		consoleSpy.mockRestore();

		const localErr = formatDsqlError(new Error('ECONNREFUSED'), {
			DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
			DATABASE_AUTH: 'local'
		});
		expect(localErr).toContain('docker compose --profile aws-light up -d postgres-dsql');
		expect(localErr).toContain('ECONNREFUSED');
	});
});
