import { randomUUID } from 'node:crypto';
import postgres, { type Sql } from 'postgres';
import { awsSources, DSQL_ADMIN_ROLE } from './aws.js';
import { ensureAppRole, grantAppTables } from './bootstrap.js';
import { withLease } from './lease.js';
import { type Dialect, type MigrationDefinition, migrateStatements } from './migrate.js';

/** Non-admin application DB role used by the Lambda Web Function (`dsql:DbConnect`). */
export const APP_ROLE = 'app';

/** Aurora DSQL provides a single database named `postgres`. */
export const DSQL_DATABASE = 'postgres';

/** Reserve 30s before Lambda timeout so migration recording and lease release can finish. */
export const JOB_MARGIN_MS = 30_000;

export interface JobEvent {
	readonly dryRun?: boolean;
}

export interface JobResult {
	readonly bootstrapped: string;
	readonly migrated: number;
	readonly resumed: number;
	readonly skipped: number;
	readonly grantedTables: boolean;
}

export interface JobDeps {
	env: Record<string, string | undefined>;
	connect: () => Sql;
	dialect: Dialect;
	migrations?: readonly MigrationDefinition[];
	holder?: string;
	deadline?: number;
	log?: (message: string) => void;
	logError?: (message: string) => void;
}

/**
 * Sanitized error thrown to the Lambda runtime so sensitive DB values are never echoed
 * in invocation responses while structured diagnostics are written to CloudWatch Logs.
 */
export class JobError extends Error {
	constructor(
		readonly step: string,
		summary: string
	) {
		super(`db-job (${step}) failed: ${summary}. See CloudWatch Logs for details.`);
		this.name = 'JobError';
	}
}

function summarizeError(error: unknown): string {
	if (error && typeof error === 'object') {
		const code = (error as { code?: unknown }).code;
		const name = (error as { name?: unknown }).name;
		if (typeof code === 'string' && code) {
			return `${typeof name === 'string' ? name : 'Error'} (code=${code})`;
		}
		if (error instanceof Error) {
			return error.name || 'Error';
		}
	}
	return 'Unexpected error';
}

/** `postgres.js` options for the admin `db-job` connection (`sslmode=verify-full`, max 1 conn). */
export function dsqlAdminOptions(host: string, token: () => Promise<string>) {
	return {
		host,
		port: 5432,
		database: DSQL_DATABASE,
		username: DSQL_ADMIN_ROLE,
		password: token,
		ssl: 'verify-full' as const,
		max: 1,
		onnotice: () => {}
	};
}

/**
 * Runs the one-off Aurora DSQL bootstrap & migration job:
 * 1. Acquires lease in `public.__job_lease`
 * 2. Ensures `app` role + `AWS IAM GRANT` + revokes stale IAM role mappings
 * 3. Executes DSQL-safe migrations (1 DDL per transaction, `CREATE INDEX ASYNC`)
 * 4. Grants DML privileges on `public` tables to `app` (idempotently)
 */
export async function runJob(_event: JobEvent | null, deps: JobDeps): Promise<JobResult> {
	const log = deps.log ?? console.log;
	const logError = deps.logError ?? console.error;
	const sql = deps.connect();
	let step = 'lease';

	try {
		return await withLease(
			sql,
			deps.holder ?? randomUUID(),
			async () => {
				step = 'bootstrap';
				await ensureAppRole(
					sql,
					{
						role: APP_ROLE,
						iamRoleArn: deps.env.APP_IAM_ROLE_ARN,
						dialect: deps.dialect
					},
					log
				);

				step = 'migrate';
				const { applied, resumed, skipped } = await migrateStatements(sql, {
					dialect: deps.dialect,
					migrations: deps.migrations,
					log,
					wait: deps.deadline === undefined ? undefined : { deadline: deps.deadline }
				});

				step = 'grant';
				const grantedTables = await grantAppTables(sql, APP_ROLE, log);

				return {
					bootstrapped: APP_ROLE,
					migrated: applied,
					resumed,
					skipped,
					grantedTables
				};
			},
			undefined,
			logError
		);
	} catch (error) {
		const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		logError(`db-job (${step}) failed: ${detail}`);
		throw new JobError(step, summarizeError(error));
	} finally {
		await sql.end();
	}
}

/** AWS Lambda Event Function handler (`job.handler`). */
export function handler(
	event: JobEvent | null = {},
	context?: { getRemainingTimeInMillis?: () => number }
): Promise<JobResult> {
	const env = process.env;
	const host = env.DSQL_ENDPOINT?.trim();
	if (!host) {
		return Promise.reject(
			new Error('DSQL_ENDPOINT is required for the Aurora DSQL db-job Lambda.')
		);
	}
	const sources = awsSources();
	const remaining = context?.getRemainingTimeInMillis?.();

	return runJob(event, {
		env,
		dialect: 'dsql',
		deadline: remaining === undefined ? undefined : Date.now() + remaining - JOB_MARGIN_MS,
		connect: () => postgres(dsqlAdminOptions(host, () => sources.dsqlToken(host, DSQL_ADMIN_ROLE)))
	});
}
