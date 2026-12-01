import type { Sql } from 'postgres';
import { describe, expect, it, vi } from 'vitest';
import { LIGHT_MIGRATIONS } from '../../../lambda/migrate.js';
import {
	ALLOWED_LOCAL_MIGRATION_HOSTS,
	connectLocalPostgres,
	resolveLocalMigrationConfig,
	runLocalMigrations
} from '../../../scripts/migrate-local.js';

interface SqlLogEntry {
	kind: 'tagged' | 'unsafe';
	text: string;
	values: unknown[];
}

function createMockSql(handler: (entry: SqlLogEntry) => unknown | Promise<unknown>): {
	sql: Sql;
	log: SqlLogEntry[];
	endCalls: Array<{ timeout?: number } | undefined>;
} {
	const log: SqlLogEntry[] = [];
	const endCalls: Array<{ timeout?: number } | undefined> = [];

	const wrapResult = (promise: Promise<unknown>) => {
		const wrapped = promise as Promise<unknown> & { values: () => Promise<unknown> };
		wrapped.values = () => promise;
		return wrapped;
	};

	const fn = ((first: unknown, ...rest: unknown[]) => {
		if (typeof first === 'string') {
			return first;
		}
		const strings = first as TemplateStringsArray;
		const entry: SqlLogEntry = {
			kind: 'tagged',
			text: strings.join('$?').replace(/\s+/g, ' ').trim(),
			values: rest
		};
		log.push(entry);
		return wrapResult(Promise.resolve(handler(entry)));
	}) as unknown as Sql;

	(fn as unknown as { unsafe: (q: string) => unknown }).unsafe = (query: string) => {
		const entry: SqlLogEntry = {
			kind: 'unsafe',
			text: query.replace(/\s+/g, ' ').trim(),
			values: []
		};
		log.push(entry);
		return wrapResult(Promise.resolve(handler(entry)));
	};

	(fn as unknown as { end: (options?: { timeout?: number }) => Promise<void> }).end =
		async (options?: { timeout?: number }) => {
			endCalls.push(options);
		};

	return { sql: fn, log, endCalls };
}

describe('AWS Light local migration config guardrails', () => {
	const validLocalUrl = 'postgres://postgres:local-dev-postgres-password@localhost:5432/postgres';

	it('requires DATABASE_AUTH=local (case-insensitive) and rejects dsql or unset', () => {
		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_URL: validLocalUrl
			})
		).toThrow('DATABASE_AUTH=local; got unset');

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'dsql',
				DATABASE_URL: validLocalUrl
			})
		).toThrow('infra/aws/light/scripts/deploy-light.sh migrations');

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'iam',
				DATABASE_URL: validLocalUrl
			})
		).toThrow('DATABASE_AUTH=local; got "iam"');

		expect(
			resolveLocalMigrationConfig({
				DATABASE_AUTH: ' LOCAL ',
				DATABASE_URL: validLocalUrl
			})
		).toEqual({
			hostname: 'localhost',
			port: 5432,
			database: 'postgres',
			username: 'postgres',
			password: 'local-dev-postgres-password',
			ssl: false
		});
	});

	it('rejects missing, placeholder, or invalid DATABASE_URL values', () => {
		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local'
			})
		).toThrow('DATABASE_URL is not configured');

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:CHANGE_ME@localhost:5432/postgres'
			})
		).toThrow('DATABASE_URL is not configured');

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'http://localhost:5432/postgres'
			})
		).toThrow('postgres:// or postgresql://');
	});

	it('allows local hosts and refuses remote hosts', () => {
		expect(ALLOWED_LOCAL_MIGRATION_HOSTS).toContain('localhost');
		expect(ALLOWED_LOCAL_MIGRATION_HOSTS).toContain('127.0.0.1');
		expect(ALLOWED_LOCAL_MIGRATION_HOSTS).toContain('::1');

		expect(
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@127.0.0.1:55433/postgres'
			})
		).toEqual({
			hostname: '127.0.0.1',
			port: 55433,
			database: 'postgres',
			username: 'postgres',
			password: 'pw',
			ssl: false
		});

		expect(
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@[::1]:5432/postgres'
			})
		).toMatchObject({
			hostname: '::1',
			port: 5432,
			database: 'postgres'
		});

		expect(
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@postgres-dsql:5432/postgres'
			})
		).toMatchObject({ hostname: 'postgres-dsql' });

		expect(
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@host.docker.internal:5432/postgres'
			})
		).toMatchObject({ hostname: 'host.docker.internal' });

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL:
					'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres?sslmode=verify-full'
			})
		).toThrow('Refusing to run db:migrate:local against non-local host');

		expect(() =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@10.0.0.5:5432/postgres'
			})
		).toThrow('Refusing to run db:migrate:local against non-local host "10.0.0.5"');
	});

	it('refuses query parameters that would retarget the connection', () => {
		for (const [param, value] of [
			['host', 'db.remote.example'],
			['hostaddr', '203.0.113.10'],
			['port', '6543']
		]) {
			expect(() =>
				resolveLocalMigrationConfig({
					DATABASE_AUTH: 'local',
					DATABASE_URL: `postgres://postgres:pw@localhost:5432/postgres?${param}=${value}`
				})
			).toThrow(`DATABASE_URL must not set "${param}" as query parameters`);
		}
	});

	it('maps sslmode to the driver option and refuses unsupported modes', () => {
		const withSslmode = (sslmode: string) =>
			resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: `postgres://postgres:pw@localhost:5432/postgres?sslmode=${sslmode}`
			});

		expect(withSslmode('disable').ssl).toBe(false);
		expect(withSslmode('require').ssl).toBe('require');
		expect(withSslmode('verify-full').ssl).toBe('verify-full');
		expect(() => withSslmode('verify-ca')).toThrow('Unsupported sslmode "verify-ca"');
	});

	it('hands the driver only the validated target, whatever else the URL or PG* env says', async () => {
		vi.stubEnv('PGHOST', 'db.remote.example');
		vi.stubEnv('PGPORT', '6543');
		vi.stubEnv('PGDATABASE', 'other');
		try {
			// The URL fragment is not part of the validated authority, so it must never reach the driver.
			const config = resolveLocalMigrationConfig({
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@localhost:55433/appdb#@db.remote.example:5432/x'
			});
			expect(config).toMatchObject({ hostname: 'localhost', port: 55433, database: 'appdb' });

			const sql = connectLocalPostgres(config);
			try {
				expect(sql.options.host).toEqual(['localhost']);
				expect(sql.options.port).toEqual([55433]);
				expect(sql.options.database).toBe('appdb');
				expect(sql.options.user).toBe('postgres');
				expect(sql.options.ssl).toBe(false);
			} finally {
				await sql.end({ timeout: 0 });
			}
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe('runLocalMigrations', () => {
	const localEnv = {
		DATABASE_AUTH: 'local',
		DATABASE_URL: 'postgres://postgres:local-dev-postgres-password@127.0.0.1:5432/postgres'
	};

	it('validates the target before connecting and never connects when the guardrails refuse', async () => {
		const connect = vi.fn();

		for (const env of [
			{ DATABASE_URL: localEnv.DATABASE_URL },
			{ DATABASE_AUTH: 'local', DATABASE_URL: 'postgres://postgres:pw@10.0.0.5:5432/postgres' },
			{
				DATABASE_AUTH: 'local',
				DATABASE_URL: 'postgres://postgres:pw@localhost:5432/postgres?host=db.remote.example'
			}
		]) {
			await expect(runLocalMigrations({ env, connect, log: () => {} })).rejects.toThrow();
		}
		expect(connect).not.toHaveBeenCalled();
	});

	it('passes the validated target (not the raw URL) to the connection factory', async () => {
		const mock = createMockSql(() => []);
		const connect = vi.fn(() => mock.sql);

		await runLocalMigrations({ env: localEnv, connect, migrations: [], log: () => {} });

		expect(connect).toHaveBeenCalledExactlyOnceWith({
			hostname: '127.0.0.1',
			port: 5432,
			database: 'postgres',
			username: 'postgres',
			password: 'local-dev-postgres-password',
			ssl: false
		});
		expect(mock.endCalls).toEqual([{ timeout: 5 }]);
	});

	it('applies LIGHT_MIGRATIONS with the postgres dialect and closes the connection', async () => {
		let tableCreated = false;
		let indexCreated = false;
		const appliedRows: Array<{ id: string; statement_hash: string }> = [];

		const makeSql = () =>
			createMockSql((entry) => {
				if (entry.text.startsWith('SELECT id, statement_hash FROM')) {
					return appliedRows;
				}
				if (entry.text.startsWith('CREATE TABLE IF NOT EXISTS public.todos')) {
					tableCreated = true;
					return [];
				}
				if (
					entry.text.includes('FROM pg_class c JOIN pg_namespace') &&
					entry.text.includes('relkind')
				) {
					return [{ found: tableCreated }];
				}
				if (entry.text.startsWith('CREATE INDEX IF NOT EXISTS idx_todos_user_created')) {
					indexCreated = true;
					return [];
				}
				if (entry.text.includes('FROM pg_index i')) {
					return indexCreated ? [{ valid: true }] : [];
				}
				if (entry.text.startsWith('INSERT INTO')) {
					const [id, hash] = entry.values.slice(-2) as [string, string];
					appliedRows.push({ id, statement_hash: hash });
					return [];
				}
				return [];
			});

		const first = makeSql();
		const firstLogs: string[] = [];
		const firstResult = await runLocalMigrations({
			env: localEnv,
			connect: () => first.sql,
			log: (msg) => firstLogs.push(msg)
		});

		expect(firstResult).toEqual({
			applied: LIGHT_MIGRATIONS.length,
			resumed: 0,
			skipped: 0
		});
		expect(first.endCalls).toEqual([{ timeout: 5 }]);
		expect(
			first.log.some((entry) =>
				entry.text.startsWith('CREATE INDEX IF NOT EXISTS idx_todos_user_created')
			)
		).toBe(true);
		expect(first.log.some((entry) => entry.text.includes('CREATE INDEX ASYNC'))).toBe(false);
		expect(first.log.some((entry) => entry.text.includes('sys.wait_for_job'))).toBe(false);
		expect(firstLogs.at(-1)).toContain('applied=2, resumed=0, skipped=0');

		// Second run skips already-applied migrations cleanly (idempotent)
		const second = makeSql();
		const secondLogs: string[] = [];
		const secondResult = await runLocalMigrations({
			env: localEnv,
			connect: () => second.sql,
			log: (msg) => secondLogs.push(msg)
		});

		expect(secondResult).toEqual({
			applied: 0,
			resumed: 0,
			skipped: LIGHT_MIGRATIONS.length
		});
		expect(second.endCalls).toEqual([{ timeout: 5 }]);
		expect(secondLogs.at(-1)).toContain('applied=0, resumed=0, skipped=2');
	});

	it('always closes the connection and adds a compose hint on connection failure', async () => {
		const refused = createMockSql(() => {
			throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
				code: 'ECONNREFUSED'
			});
		});

		await expect(
			runLocalMigrations({
				env: localEnv,
				connect: () => refused.sql,
				log: () => {}
			})
		).rejects.toThrow('docker compose --profile aws-light up -d postgres-dsql');
		expect(refused.endCalls).toEqual([{ timeout: 5 }]);

		const aggregateRefused = createMockSql(() => {
			throw new AggregateError(
				[Object.assign(new Error('connect ECONNREFUSED ::1:5432'), { code: 'ECONNREFUSED' })],
				''
			);
		});

		await expect(
			runLocalMigrations({
				env: localEnv,
				connect: () => aggregateRefused.sql,
				log: () => {}
			})
		).rejects.toThrow('Could not reach local PostgreSQL at 127.0.0.1:5432/postgres');
		expect(aggregateRefused.endCalls).toEqual([{ timeout: 5 }]);

		const sqlFailure = createMockSql(() => {
			throw Object.assign(new Error('permission denied for schema public'), { code: '42501' });
		});

		await expect(
			runLocalMigrations({
				env: localEnv,
				connect: () => sqlFailure.sql,
				log: () => {}
			})
		).rejects.toThrow('permission denied for schema public');
		expect(sqlFailure.endCalls).toEqual([{ timeout: 5 }]);
	});
});
