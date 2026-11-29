import { createHash } from 'node:crypto';
import type { Sql } from 'postgres';
import { withSerializationRetry } from '../src/lib/server/light/aws/retry.js';
import { type CreatedObject, createdObject, dsqlProblems, toDsqlStatement } from './dsql.js';
import { createIfAbsent } from './lease.js';

export type Dialect = 'dsql' | 'postgres';

export const MIGRATIONS_SCHEMA = 'public';
export const MIGRATIONS_TABLE = '__schema_migrations';

export interface MigrationDefinition {
	readonly id: string;
	/** Single PostgreSQL DDL statement (transformed automatically for Aurora DSQL). */
	readonly sql: string;
}

/**
 * Built-in AWS Light schema migrations (application data only; Better Auth stays stateless JWE).
 * Each entry MUST contain strictly one DDL statement so Aurora DSQL executes 1 DDL per transaction.
 */
export const LIGHT_MIGRATIONS: readonly MigrationDefinition[] = [
	{
		id: '0001_create_todos_table',
		sql: `CREATE TABLE IF NOT EXISTS public.todos (
	id uuid PRIMARY KEY,
	user_id text NOT NULL,
	title text NOT NULL,
	completed boolean NOT NULL DEFAULT false,
	created_at timestamptz NOT NULL,
	updated_at timestamptz NOT NULL
)`
	},
	{
		id: '0002_create_todos_user_created_index',
		sql: 'CREATE INDEX idx_todos_user_created ON public.todos (user_id, created_at)'
	}
];

export interface PlannedMigration {
	readonly id: string;
	readonly hash: string;
	readonly statement: string;
	readonly target: CreatedObject | undefined;
}

export interface MigrationPlan {
	readonly pending: PlannedMigration[];
	readonly changed: string[];
	readonly problems: string[];
}

export interface JobWait {
	readonly deadline: number;
	readonly pollMs?: number;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly now?: () => number;
}

const NO_DEADLINE: JobWait = { deadline: Number.POSITIVE_INFINITY };
const POLL_MS = 2000;
const FRESH_JOB_LOOKUPS = 5;
const FRESH_JOB_MS = 1000;

const hashOf = (statement: string) => createHash('sha256').update(statement.trim()).digest('hex');
const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const read = <T>(fn: () => Promise<T>) => withSerializationRetry(fn, { readOnly: true });

function toPostgresIdempotentStatement(statement: string): string {
	return statement.replace(
		/^(\s*CREATE\s+(?:UNIQUE\s+)?INDEX)(\s+)(?!IF\s+NOT\s+EXISTS\b)/i,
		'$1 IF NOT EXISTS$2'
	);
}

export function planMigrations(
	migrations: readonly MigrationDefinition[],
	applied: ReadonlyMap<string, string>,
	dialect: Dialect
): MigrationPlan {
	const pending: PlannedMigration[] = [];
	const changed: string[] = [];
	const problems: string[] = [];

	for (const migration of migrations) {
		const hash = hashOf(migration.sql);
		const existingHash = applied.get(migration.id);
		if (existingHash !== undefined) {
			if (existingHash !== hash) {
				changed.push(migration.id);
			}
			continue;
		}

		const statement =
			dialect === 'dsql'
				? toDsqlStatement(migration.sql).trim()
				: toPostgresIdempotentStatement(migration.sql).trim();

		if (dialect === 'dsql') {
			for (const problem of dsqlProblems(statement)) {
				problems.push(`${migration.id}: ${problem}`);
			}
		}

		pending.push({
			id: migration.id,
			hash,
			statement,
			target: createdObject(statement)
		});
	}

	return { pending, changed, problems };
}

export interface MigrateResult {
	readonly applied: number;
	readonly resumed: number;
	readonly skipped: number;
}

export interface MigrateOptions {
	readonly dialect: Dialect;
	readonly migrations?: readonly MigrationDefinition[];
	readonly log?: (message: string) => void;
	readonly wait?: JobWait;
}

interface JobRow {
	readonly jobId: string;
	readonly status: string;
	readonly details: string | null;
}

const toJobRow = (row: { job_id: unknown; status: unknown; details: unknown }): JobRow => ({
	jobId: String(row.job_id),
	status: String(row.status),
	details: row.details === null || row.details === undefined ? null : String(row.details)
});

async function tableExists(sql: Sql, schema: string, name: string): Promise<boolean> {
	const [{ found }] = await read(
		() => sql<{ found: boolean }[]>`
			SELECT EXISTS (
				SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE n.nspname = ${schema} AND c.relname = ${name} AND c.relkind IN ('r', 'p')
			) AS found
		`
	);
	return found;
}

async function indexState(
	sql: Sql,
	schema: string,
	name: string
): Promise<'valid' | 'invalid' | 'absent'> {
	const rows = await read(
		() => sql<{ valid: boolean }[]>`
			SELECT i.indisvalid AS valid
			FROM pg_index i
				JOIN pg_class c ON c.oid = i.indexrelid
				JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = ${schema} AND c.relname = ${name}
		`
	);
	if (rows.length === 0) return 'absent';
	return rows[0].valid ? 'valid' : 'invalid';
}

async function latestIndexJob(sql: Sql, objectName: string): Promise<JobRow | undefined> {
	const rows = await read(
		() => sql<{ job_id: unknown; status: unknown; details: unknown }[]>`
			SELECT job_id, status, details FROM sys.jobs
			WHERE job_type = 'INDEX_BUILD' AND object_name = ${objectName}
			ORDER BY start_time DESC LIMIT 1
		`
	);
	return rows[0] ? toJobRow(rows[0]) : undefined;
}

async function jobById(sql: Sql, jobId: string): Promise<JobRow | undefined> {
	const rows = await read(
		() => sql<{ job_id: unknown; status: unknown; details: unknown }[]>`
			SELECT job_id, status, details FROM sys.jobs WHERE job_id = ${jobId}
		`
	);
	return rows[0] ? toJobRow(rows[0]) : undefined;
}

function jobIdOf(rows: readonly unknown[][]): string | undefined {
	const value = rows[0]?.[0];
	return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Confirms an Aurora DSQL async job result using `CALL sys.wait_for_job(job_id)`. */
export async function asyncJobSucceeded(sql: Sql, jobId: string): Promise<boolean> {
	const rows = await withSerializationRetry(() => sql`CALL sys.wait_for_job(${jobId})`.values());
	const value = rows[0]?.[0];
	return value === true || value === 't' || value === 'true';
}

/**
 * Polls `sys.jobs` until an async DSQL job reaches `completed` or `failed`, then confirms
 * with `CALL sys.wait_for_job(job_id)`. Respects Lambda's remaining execution deadline.
 */
export async function awaitAsyncJob(
	sql: Sql,
	jobId: string,
	wait: JobWait,
	log: (message: string) => void,
	options: { created?: boolean } = {}
): Promise<boolean> {
	const now = wait.now ?? Date.now;
	const sleep = wait.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const pollMs = wait.pollMs ?? POLL_MS;
	let lookups = options.created ? FRESH_JOB_LOOKUPS : 1;

	for (;;) {
		const job = await jobById(sql, jobId);
		if (!job) {
			lookups -= 1;
			if (lookups > 0 && now() + FRESH_JOB_MS <= wait.deadline) {
				await sleep(FRESH_JOB_MS);
				continue;
			}
			throw new Error(`Async job ${jobId} was not found in sys.jobs.`);
		}

		lookups = 0;
		if (job.status === 'completed' || job.status === 'failed') {
			let succeeded: boolean;
			try {
				succeeded = await asyncJobSucceeded(sql, jobId);
			} catch (error) {
				if (job.status !== 'failed') throw error;
				log(`job ${jobId}: sys.wait_for_job threw for failed job (${String(error)})`);
				succeeded = false;
			}
			if (succeeded !== (job.status === 'completed')) {
				throw new Error(
					`Async job ${jobId} status mismatch: sys.jobs=${job.status}, sys.wait_for_job=${String(succeeded)}.`
				);
			}
			if (!succeeded) {
				log(`job ${jobId} failed (${job.details ?? 'no details'})`);
			}
			return succeeded;
		}

		if (job.status !== 'submitted' && job.status !== 'processing') {
			throw new Error(`Async job ${jobId} has unexpected status "${job.status}".`);
		}

		if (now() + pollMs > wait.deadline) {
			throw new Error(
				`Async job ${jobId} is still "${job.status}" near Lambda timeout; re-invoke db-job to continue waiting.`
			);
		}

		await sleep(pollMs);
	}
}

async function applyIndexStatement(
	sql: Sql,
	step: PlannedMigration,
	index: Extract<CreatedObject, { kind: 'index' }>,
	dialect: Dialect,
	log: (message: string) => void,
	wait: JobWait,
	resume: boolean
): Promise<'ran' | 'resumed'> {
	const fullName = `${index.schema}.${index.name}`;
	let state = resume ? await indexState(sql, index.schema, index.name) : 'absent';

	if (state === 'invalid') {
		if (dialect !== 'dsql') {
			throw new Error(
				`Index ${fullName} is INVALID. Inspect and DROP INDEX before re-running migrations.`
			);
		}
		const job = await latestIndexJob(sql, fullName);
		if (!job) {
			throw new Error(
				`Index ${fullName} is INVALID and no INDEX_BUILD job exists in sys.jobs. Inspect and DROP INDEX manually.`
			);
		}
		let failed = job.status === 'failed';
		if (job.status === 'submitted' || job.status === 'processing') {
			log(`migrate: ${step.id}: awaiting in-progress index build job ${job.jobId}`);
			failed = !(await awaitAsyncJob(sql, job.jobId, wait, log));
			state = await indexState(sql, index.schema, index.name);
		} else if (!failed) {
			throw new Error(
				`Index ${fullName} is INVALID with unexpected latest job status "${job.status}".`
			);
		}

		if (failed) {
			log(`migrate: ${step.id}: dropping failed INVALID index ${fullName} and recreating`);
			await withSerializationRetry(() =>
				sql.unsafe(`DROP INDEX ${quoteIdent(index.schema)}.${quoteIdent(index.name)}`)
			);
			state = 'absent';
		} else if (state !== 'valid') {
			throw new Error(`Index ${fullName} job succeeded but index remains INVALID.`);
		}
	}

	if (state === 'valid') {
		log(`migrate: ${step.id}: index ${fullName} already valid; recording as resumed`);
		return 'resumed';
	}

	const rows = await withSerializationRetry(() => sql.unsafe(step.statement).values());
	if (dialect === 'dsql') {
		const jobId = jobIdOf(rows);
		if (!jobId) {
			if ((await indexState(sql, index.schema, index.name)) === 'valid') {
				return 'resumed';
			}
			throw new Error(
				`CREATE INDEX ASYNC for ${fullName} returned no job_id and index is not valid.`
			);
		}
		const ok = await awaitAsyncJob(sql, jobId, wait, log, { created: true });
		if (!ok) {
			throw new Error(`Aurora DSQL async index job ${jobId} failed for ${fullName}.`);
		}
	}

	if ((await indexState(sql, index.schema, index.name)) !== 'valid') {
		throw new Error(`Index ${fullName} did not become valid after creation.`);
	}
	return 'ran';
}

/**
 * Executes DSQL-safe migrations one DDL statement per transaction, polling `sys.jobs`
 * and `CALL sys.wait_for_job` for async index builds, then recording completion separately.
 */
export async function migrateStatements(sql: Sql, options: MigrateOptions): Promise<MigrateResult> {
	const log = options.log ?? console.log;
	const wait = options.wait ?? NO_DEADLINE;
	const migrations = options.migrations ?? LIGHT_MIGRATIONS;
	const migrationsTableSql = `"${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}"`;

	await createIfAbsent(
		sql,
		`CREATE TABLE IF NOT EXISTS ${migrationsTableSql} (
			id text PRIMARY KEY,
			statement_hash text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`
	);

	const rows = await read(() =>
		sql.unsafe<{ id: string; statement_hash: string }[]>(
			`SELECT id, statement_hash FROM ${migrationsTableSql}`
		)
	);
	const applied = new Map(rows.map((row) => [row.id, row.statement_hash]));
	const plan = planMigrations(migrations, applied, options.dialect);

	if (plan.problems.length > 0) {
		throw new Error(
			`Migration failed Aurora DSQL compatibility checks (no statements executed): ${plan.problems.join(' | ')}`
		);
	}

	for (const id of plan.changed) {
		console.warn(
			`migrate: ${id} changed after being applied (skipping; add a new migration instead).`
		);
	}

	let resumed = 0;
	for (const [position, step] of plan.pending.entries()) {
		let outcome: 'ran' | 'resumed' = 'ran';
		const canResume = position === 0;

		if (step.target?.kind === 'table') {
			if (canResume && (await tableExists(sql, step.target.schema, step.target.name))) {
				log(
					`migrate: ${step.id}: table ${step.target.schema}.${step.target.name} already exists; recording as resumed`
				);
				outcome = 'resumed';
			} else {
				await withSerializationRetry(() => sql.unsafe(step.statement));
				if (!(await tableExists(sql, step.target.schema, step.target.name))) {
					throw new Error(
						`Table ${step.target.schema}.${step.target.name} was not found after migration ${step.id}.`
					);
				}
			}
		} else if (step.target?.kind === 'index') {
			outcome = await applyIndexStatement(
				sql,
				step,
				step.target,
				options.dialect,
				log,
				wait,
				canResume
			);
		} else if (step.statement) {
			await withSerializationRetry(() => sql.unsafe(step.statement));
		}

		// Record applied migration in a separate DML transaction (never mix DDL + DML in DSQL).
		await withSerializationRetry(
			() => sql`
				INSERT INTO ${sql(MIGRATIONS_SCHEMA)}.${sql(MIGRATIONS_TABLE)} (id, statement_hash)
				VALUES (${step.id}, ${step.hash})
				ON CONFLICT (id) DO NOTHING
			`
		);

		if (outcome === 'resumed') {
			resumed += 1;
		} else {
			log(`migrate: applied ${step.id}`);
		}
	}

	return {
		applied: plan.pending.length,
		resumed,
		skipped: applied.size
	};
}
