import type { Sql } from 'postgres';
import { describe, expect, it, vi } from 'vitest';
import {
	ensureAppRole,
	grantAppTables,
	quoteIamRoleArn,
	quoteLiteral,
	quoteRole
} from '../../../lambda/bootstrap.js';
import { createdObject, dsqlProblems, maskSql, toDsqlStatement } from '../../../lambda/dsql.js';
import { APP_ROLE, dsqlAdminOptions, JobError, runJob } from '../../../lambda/job.js';
import { LEASE_SCHEMA, LEASE_TABLE, withLease } from '../../../lambda/lease.js';
import {
	awaitAsyncJob,
	LIGHT_MIGRATIONS,
	migrateStatements,
	planMigrations
} from '../../../lambda/migrate.js';

interface SqlLogEntry {
	kind: 'tagged' | 'unsafe';
	text: string;
	values: unknown[];
}

function createMockSql(handler: (entry: SqlLogEntry) => unknown | Promise<unknown>): {
	sql: Sql;
	log: SqlLogEntry[];
	ended: () => boolean;
} {
	const log: SqlLogEntry[] = [];
	let isEnded = false;

	const wrapResult = (promise: Promise<unknown>) => {
		const wrapped = promise as Promise<unknown> & { values: () => Promise<unknown> };
		wrapped.values = () => promise;
		return wrapped;
	};

	const fn = ((first: unknown, ...rest: unknown[]) => {
		// Identifier call: sql('public')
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

	(fn as unknown as { end: () => Promise<void> }).end = async () => {
		isEnded = true;
	};

	return { sql: fn, log, ended: () => isEnded };
}

describe('Aurora DSQL SQL transformer & compatibility linter', () => {
	it('masks comments, quoted strings, and dollar quotes without shifting offsets', () => {
		const sql = "CREATE TABLE t (a text DEFAULT 'TRUNCATE; -- not comment') -- trailing";
		const masked = maskSql(sql);
		expect(masked.length).toBe(sql.length);
		expect(masked).not.toContain('TRUNCATE');
		expect(masked).not.toContain('trailing');
	});

	it('rewrites CREATE INDEX to CREATE INDEX ASYNC IF NOT EXISTS and validates all built-in migrations', () => {
		for (const migration of LIGHT_MIGRATIONS) {
			const transformed = toDsqlStatement(migration.sql);
			expect(dsqlProblems(transformed)).toEqual([]);
		}

		expect(
			toDsqlStatement(
				'CREATE INDEX idx_todos ON public.todos USING btree (user_id ASC, created_at)'
			)
		).toBe('CREATE INDEX ASYNC IF NOT EXISTS idx_todos ON public.todos (user_id, created_at)');

		expect(toDsqlStatement('ALTER TABLE public.todos VALIDATE CONSTRAINT chk_title')).toBe(
			'ALTER TABLE ASYNC public.todos VALIDATE CONSTRAINT chk_title'
		);

		expect(createdObject('CREATE TABLE IF NOT EXISTS public.todos (id uuid PRIMARY KEY)')).toEqual({
			kind: 'table',
			schema: 'public',
			name: 'todos'
		});
		expect(
			createdObject(
				'CREATE INDEX ASYNC IF NOT EXISTS idx_todos_user_created ON public.todos (user_id)'
			)
		).toEqual({
			kind: 'index',
			schema: 'public',
			name: 'idx_todos_user_created',
			table: 'todos'
		});
	});

	it('catches unsupported Aurora DSQL DDL patterns', () => {
		expect(dsqlProblems('CREATE TABLE a (id uuid); CREATE TABLE b (id uuid);')).toHaveLength(1);
		expect(dsqlProblems('SAVEPOINT sp1')).toEqual(['SAVEPOINT is unsupported in Aurora DSQL.']);
		expect(dsqlProblems('TRUNCATE public.todos')).toHaveLength(1);
		expect(dsqlProblems('CREATE TABLE t (id serial PRIMARY KEY)')).toHaveLength(1);
		expect(dsqlProblems("CREATE TYPE status_enum AS ENUM ('open')")).toHaveLength(1);
		expect(dsqlProblems('CREATE EXTENSION IF NOT EXISTS pgcrypto')).toHaveLength(1);
		expect(dsqlProblems('CREATE INDEX idx_a ON public.todos (user_id)')).toContain(
			'CREATE INDEX must use ASYNC in Aurora DSQL.'
		);
		expect(dsqlProblems('CREATE INDEX ASYNC idx_a ON public.todos (created_at DESC)')).toContain(
			'CREATE INDEX column ASC/DESC modifiers are unsupported in Aurora DSQL.'
		);
		expect(
			dsqlProblems('ALTER TABLE public.todos ADD COLUMN priority integer NOT NULL DEFAULT 0')
		).toContain('ALTER TABLE ADD COLUMN cannot include constraints or DEFAULT in Aurora DSQL.');
		expect(dsqlProblems('ALTER TABLE public.todos ADD CHECK (length(title) > 0)')).toContain(
			'ALTER TABLE ADD FOREIGN KEY / CHECK must specify NOT VALID in Aurora DSQL.'
		);
		expect(dsqlProblems('ALTER TABLE public.todos ALTER COLUMN title SET NOT NULL')).toContain(
			'ALTER TABLE SET NOT NULL is unsupported in Aurora DSQL.'
		);
	});
});

describe('db-job bootstrap, lease, async index migration, and runner', () => {
	const currentArn = 'arn:aws:iam::123456789012:role/agent-ready-web-exec';
	const staleArn = 'arn:aws:iam::123456789012:role/agent-ready-web-old';

	it('validates role names and IAM ARNs safely', () => {
		expect(quoteRole('app')).toBe('"app"');
		expect(() => quoteRole('App-Bad')).toThrow('Invalid database role name');
		expect(quoteIamRoleArn(currentArn)).toBe(`'${currentArn}'`);
		expect(() => quoteIamRoleArn('not-an-arn')).toThrow('valid AWS IAM role ARN');
		expect(quoteLiteral("o'clock")).toBe("'o''clock'");
	});

	it('creates app role, grants current IAM ARN, revokes stale ARNs, and skips unnecessary GRANT DDL', async () => {
		let iamMappings = [staleArn];
		const { sql, log } = createMockSql((entry) => {
			if (entry.text.includes('FROM pg_roles')) return [{ found: false }];
			if (entry.text.includes('FROM sys.iam_pg_role_mappings')) {
				return iamMappings.map((arn) => ({ arn }));
			}
			if (entry.text.startsWith('AWS IAM GRANT')) {
				iamMappings = [...iamMappings, currentArn];
				return [];
			}
			if (entry.text.startsWith('AWS IAM REVOKE')) {
				iamMappings = iamMappings.filter((a) => a !== staleArn);
				return [];
			}
			if (entry.text.includes('has_schema_privilege')) return [{ usable: false }];
			return [];
		});

		await ensureAppRole(sql, { role: 'app', iamRoleArn: currentArn, dialect: 'dsql' }, () => {});

		const executed = log.filter((e) => e.kind === 'unsafe').map((e) => e.text);
		expect(executed).toEqual([
			'CREATE ROLE "app" WITH LOGIN',
			`AWS IAM GRANT "app" TO '${currentArn}'`,
			`AWS IAM REVOKE "app" FROM '${staleArn}'`,
			'GRANT USAGE ON SCHEMA public TO "app"'
		]);

		// Idempotent table grants: skips GRANT when privileges already exist
		const { sql: alreadyGrantedSql, log: skipLog } = createMockSql(() => [{ missing: false }]);
		expect(await grantAppTables(alreadyGrantedSql, 'app', () => {})).toBe(false);
		expect(skipLog.filter((e) => e.kind === 'unsafe')).toHaveLength(0);

		const { sql: needsGrantSql, log: grantLog } = createMockSql((entry) =>
			entry.kind === 'tagged' ? [{ missing: true }] : []
		);
		expect(await grantAppTables(needsGrantSql, 'app', () => {})).toBe(true);
		expect(grantLog.filter((e) => e.kind === 'unsafe').map((e) => e.text)).toEqual([
			'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "app"'
		]);
	});

	it('acquires and releases public.__job_lease and rejects concurrent holders', async () => {
		const { sql, log } = createMockSql((entry) => {
			if (entry.text.startsWith('INSERT INTO')) return { count: 1 };
			return [];
		});

		const result = await withLease(sql, 'holder-1', async () => 'done');
		expect(result).toBe('done');
		expect(log[0]?.text).toContain(`CREATE TABLE IF NOT EXISTS "${LEASE_SCHEMA}"."${LEASE_TABLE}"`);
		expect(log.at(-1)?.text).toContain('DELETE FROM');

		const { sql: busySql } = createMockSql((entry) => {
			if (entry.text.startsWith('INSERT INTO')) return { count: 0 };
			return [];
		});
		await expect(withLease(busySql, 'holder-2', async () => 'never')).rejects.toThrow(
			'Another db-job instance holds lease'
		);
	});

	it('polls sys.jobs and confirms CALL sys.wait_for_job for CREATE INDEX ASYNC migrations', async () => {
		let pollCount = 0;
		let tableCreated = false;
		let indexCreated = false;

		const { sql, log } = createMockSql((entry) => {
			if (entry.text.startsWith('SELECT id, statement_hash FROM')) return [];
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
			if (entry.text.startsWith('CREATE INDEX ASYNC IF NOT EXISTS idx_todos_user_created')) {
				return [['job-123']];
			}
			if (entry.text.includes('FROM sys.jobs WHERE job_id')) {
				pollCount += 1;
				if (pollCount === 1) return [{ job_id: 'job-123', status: 'processing', details: null }];
				indexCreated = true;
				return [{ job_id: 'job-123', status: 'completed', details: null }];
			}
			if (entry.text.includes('CALL sys.wait_for_job')) {
				return [[true]];
			}
			if (entry.text.includes('FROM pg_index i')) {
				return indexCreated ? [{ valid: true }] : [];
			}
			return [];
		});

		const res = await migrateStatements(sql, {
			dialect: 'dsql',
			log: () => {},
			wait: {
				deadline: Number.POSITIVE_INFINITY,
				pollMs: 1,
				sleep: async () => {}
			}
		});

		expect(res).toEqual({ applied: 2, resumed: 0, skipped: 0 });
		expect(log.some((e) => e.text.includes('CALL sys.wait_for_job'))).toBe(true);
		expect(pollCount).toBe(2);
	});

	it('rejects async job waits when Lambda deadline is imminent', async () => {
		const { sql } = createMockSql(() => [
			{ job_id: 'job-slow', status: 'processing', details: null }
		]);
		await expect(
			awaitAsyncJob(
				sql,
				'job-slow',
				{ deadline: 1000, pollMs: 500, now: () => 800, sleep: async () => {} },
				() => {}
			)
		).rejects.toThrow('near Lambda timeout');
	});

	it('plans pending migrations and rejects incompatible DSQL SQL before executing anything', () => {
		const plan = planMigrations(
			[{ id: '0001_bad', sql: 'CREATE TABLE bad (id serial PRIMARY KEY)' }],
			new Map(),
			'dsql'
		);
		expect(plan.problems).toHaveLength(1);
		expect(plan.problems[0]).toContain('SERIAL types are unsupported');
	});

	it('runs end-to-end db-job sequence and wraps errors in sanitized JobError', async () => {
		const opts = dsqlAdminOptions('cluster.dsql.ap-northeast-1.on.aws', async () => 'admin-token');
		expect(opts.ssl).toBe('verify-full');
		expect(opts.username).toBe('admin');
		expect(opts.max).toBe(1);

		const { sql, ended } = createMockSql((entry) => {
			if (entry.text.startsWith('INSERT INTO')) return { count: 1 };
			if (entry.text.includes('FROM pg_roles')) return [{ found: true }];
			if (entry.text.includes('FROM sys.iam_pg_role_mappings')) return [{ arn: currentArn }];
			if (entry.text.includes('has_schema_privilege')) return [{ usable: true }];
			if (entry.text.startsWith('SELECT id, statement_hash FROM')) {
				return LIGHT_MIGRATIONS.map((m) => ({
					id: m.id,
					statement_hash: 'pre-applied'
				}));
			}
			if (entry.text.includes('has_table_privilege')) return [{ missing: false }];
			return [];
		});

		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const result = await runJob(
			{},
			{
				env: { APP_IAM_ROLE_ARN: currentArn },
				dialect: 'dsql',
				connect: () => sql,
				log: () => {},
				logError: () => {}
			}
		);
		warnSpy.mockRestore();

		expect(result).toEqual({
			bootstrapped: APP_ROLE,
			migrated: 0,
			resumed: 0,
			skipped: LIGHT_MIGRATIONS.length,
			grantedTables: false
		});
		expect(ended()).toBe(true);

		// Failure produces sanitized JobError without echoing sensitive values
		const logError = vi.fn();
		const { sql: failingSql, ended: failEnded } = createMockSql((entry) => {
			if (entry.text.startsWith('INSERT INTO')) return { count: 1 };
			if (entry.text.includes('FROM pg_roles')) {
				throw Object.assign(new Error('sensitive row value=secret123'), { code: '42501' });
			}
			return [];
		});

		await expect(
			runJob(
				{},
				{
					env: { APP_IAM_ROLE_ARN: currentArn },
					dialect: 'dsql',
					connect: () => failingSql,
					log: () => {},
					logError
				}
			)
		).rejects.toSatisfy((err: unknown) => {
			expect(err).toBeInstanceOf(JobError);
			expect((err as JobError).step).toBe('bootstrap');
			expect((err as JobError).message).not.toContain('secret123');
			expect((err as JobError).message).toContain('code=42501');
			return true;
		});
		expect(logError).toHaveBeenCalled();
		expect(failEnded()).toBe(true);
	});
});
