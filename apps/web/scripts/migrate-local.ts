/**
 * Applies the AWS Light schema migrations (`LIGHT_MIGRATIONS`) to the local PostgreSQL 18
 * container using the `postgres` dialect so the local schema and `public.__schema_migrations`
 * table match the deployed Aurora DSQL `db-job` Lambda.
 */
import postgres, { type Sql } from 'postgres';
import {
	LIGHT_MIGRATIONS,
	type MigrateResult,
	type MigrationDefinition,
	migrateStatements
} from '../lambda/migrate.js';
import { parseDsqlConnectionUrl } from '../src/lib/server/light/aws/config.js';
import { connectionLoss } from '../src/lib/server/light/aws/retry.js';

export const ALLOWED_LOCAL_MIGRATION_HOSTS = [
	'localhost',
	'127.0.0.1',
	'::1',
	'postgres-dsql',
	'host.docker.internal'
] as const;

const LOCAL_COMPOSE_HINT = 'docker compose --profile aws-light up -d postgres-dsql';
const DEPLOYED_MIGRATIONS_HINT = 'infra/aws/light/scripts/deploy-light.sh migrations';

const CONNECTION_ERROR_CODES = new Set([
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'EHOSTUNREACH',
	'ETIMEDOUT',
	'CONNECT_TIMEOUT',
	'CONNECTION_CLOSED',
	'57P03'
]);

export interface LocalMigrationConfig {
	readonly databaseUrl: string;
	readonly hostname: string;
	readonly port: number;
	readonly database: string;
}

export interface RunLocalMigrationsDeps {
	readonly env?: Record<string, string | undefined>;
	readonly connect?: (databaseUrl: string) => Sql;
	readonly migrations?: readonly MigrationDefinition[];
	readonly log?: (message: string) => void;
}

function collectErrorCodes(error: unknown, depth = 0): string[] {
	if (!error || typeof error !== 'object' || depth >= 5) {
		return [];
	}
	const codes: string[] = [];
	const code = (error as { code?: unknown }).code;
	if (typeof code === 'string' && code) {
		codes.push(code);
	}
	if (error instanceof AggregateError) {
		for (const inner of error.errors) {
			codes.push(...collectErrorCodes(inner, depth + 1));
		}
	}
	const cause = (error as { cause?: unknown }).cause;
	if (cause) {
		codes.push(...collectErrorCodes(cause, depth + 1));
	}
	return codes;
}

function isConnectionError(error: unknown): boolean {
	if (connectionLoss(error) !== undefined) {
		return true;
	}
	return collectErrorCodes(error).some((code) => CONNECTION_ERROR_CODES.has(code));
}

function describeError(error: unknown): string {
	if (error instanceof AggregateError && !error.message) {
		const parts = error.errors.map((inner) => describeError(inner)).filter(Boolean);
		if (parts.length > 0) {
			return parts.join('; ');
		}
	}
	if (error instanceof Error) {
		if (error.message) {
			return error.message;
		}
		const code = (error as { code?: unknown }).code;
		if (typeof code === 'string' && code) {
			return code;
		}
		return error.name;
	}
	return String(error);
}

/**
 * Validates environment variables for local AWS Light schema migrations.
 *
 * Refuses to run unless `DATABASE_AUTH=local` and `DATABASE_URL` targets an allowed local host,
 * preventing accidental runs against deployed Aurora DSQL or remote PostgreSQL instances.
 */
export function resolveLocalMigrationConfig(
	env: Record<string, string | undefined> = process.env
): LocalMigrationConfig {
	const rawAuth = env.DATABASE_AUTH?.trim().toLowerCase() ?? '';
	if (rawAuth !== 'local') {
		const current = rawAuth ? `"${rawAuth}"` : 'unset';
		throw new Error(
			`db:migrate:local only runs for local PostgreSQL (DATABASE_AUTH=local; got ${current}). ` +
				`For deployed Amazon Aurora DSQL clusters, run "${DEPLOYED_MIGRATIONS_HINT}" instead.`
		);
	}

	const databaseUrl = env.DATABASE_URL?.trim() ?? '';
	if (!databaseUrl || databaseUrl.includes('CHANGE_ME')) {
		throw new Error(
			'DATABASE_URL is not configured. Set DATABASE_URL to your local PostgreSQL 18 database ' +
				'(e.g. postgres://postgres:local-dev-postgres-password@localhost:5432/postgres) in apps/web/.env.'
		);
	}

	const parsed = parseDsqlConnectionUrl(databaseUrl);
	const normalizedHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	if (
		!normalizedHost ||
		!(ALLOWED_LOCAL_MIGRATION_HOSTS as readonly string[]).includes(normalizedHost)
	) {
		throw new Error(
			`Refusing to run db:migrate:local against non-local host "${parsed.hostname || '(empty)'}". ` +
				`Allowed local hosts: ${ALLOWED_LOCAL_MIGRATION_HOSTS.join(', ')}. ` +
				`For deployed Amazon Aurora DSQL clusters, run "${DEPLOYED_MIGRATIONS_HINT}" instead.`
		);
	}

	return {
		databaseUrl,
		hostname: normalizedHost,
		port: parsed.port,
		database: parsed.database
	};
}

/**
 * Connects to the local PostgreSQL 18 container and applies `LIGHT_MIGRATIONS` using the
 * `postgres` dialect, closing the connection in all code paths.
 */
export async function runLocalMigrations(
	deps: RunLocalMigrationsDeps = {}
): Promise<MigrateResult> {
	const log = deps.log ?? console.log;
	const config = resolveLocalMigrationConfig(deps.env ?? process.env);
	const connect =
		deps.connect ??
		((url: string) =>
			postgres(url, {
				max: 1,
				connect_timeout: 10,
				onnotice: () => {}
			}));
	const sql = connect(config.databaseUrl);

	try {
		const result = await migrateStatements(sql, {
			dialect: 'postgres',
			migrations: deps.migrations ?? LIGHT_MIGRATIONS,
			log
		});
		log(
			`migrate:local complete (${config.hostname}:${config.port}/${config.database}): ` +
				`applied=${result.applied}, resumed=${result.resumed}, skipped=${result.skipped}`
		);
		return result;
	} catch (error) {
		if (isConnectionError(error)) {
			throw new Error(
				`Could not reach local PostgreSQL at ${config.hostname}:${config.port}/${config.database}. ` +
					`Start it with "${LOCAL_COMPOSE_HINT}". (${describeError(error)})`,
				{ cause: error }
			);
		}
		throw error;
	} finally {
		await sql.end({ timeout: 5 });
	}
}

const isMain = (import.meta as ImportMeta & { main?: boolean }).main === true;
if (isMain) {
	runLocalMigrations().catch((error: unknown) => {
		console.error(`Error: ${describeError(error)}`);
		process.exit(1);
	});
}
