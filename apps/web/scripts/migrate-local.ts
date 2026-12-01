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

/** `sslmode` values the driver accepts; anything else is refused instead of being guessed. */
const SUPPORTED_SSL_MODES = ['require', 'allow', 'prefer', 'verify-full'] as const;
type LocalMigrationSsl = false | (typeof SUPPORTED_SSL_MODES)[number];

/**
 * Query parameters the driver would read as a connection target. They are refused so the host and
 * port that pass the local allowlist are the only ones the migration can ever connect to.
 */
const TARGET_OVERRIDE_PARAMS = ['host', 'hostaddr', 'port'] as const;

/**
 * Validated connection target. The driver is given these fields (never the raw `DATABASE_URL`), so
 * what the guardrails checked is exactly what gets connected to, regardless of how the driver
 * itself would parse the URL or which `PG*` environment variables are set.
 */
export interface LocalMigrationConfig {
	readonly hostname: string;
	readonly port: number;
	readonly database: string;
	readonly username: string;
	readonly password: string;
	readonly ssl: LocalMigrationSsl;
}

export interface RunLocalMigrationsDeps {
	readonly env?: Record<string, string | undefined>;
	readonly connect?: (config: LocalMigrationConfig) => Sql;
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
	const overrides = TARGET_OVERRIDE_PARAMS.filter((name) =>
		new URL(databaseUrl).searchParams.has(name)
	);
	if (overrides.length > 0) {
		throw new Error(
			`DATABASE_URL must not set ${overrides.map((name) => `"${name}"`).join(', ')} as query ` +
				'parameters for db:migrate:local. Put the local host and port in the URL itself ' +
				'(e.g. postgres://postgres:<password>@localhost:5432/postgres).'
		);
	}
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

	const sslmode = parsed.sslmode ?? 'disable';
	if (sslmode !== 'disable' && !(SUPPORTED_SSL_MODES as readonly string[]).includes(sslmode)) {
		throw new Error(
			`Unsupported sslmode "${sslmode}" for db:migrate:local. ` +
				`Use one of: disable, ${SUPPORTED_SSL_MODES.join(', ')}.`
		);
	}

	return {
		hostname: normalizedHost,
		port: parsed.port,
		database: parsed.database,
		username: parsed.username,
		password: parsed.password,
		ssl: sslmode === 'disable' ? false : (sslmode as LocalMigrationSsl)
	};
}

/**
 * Opens the (lazy) driver client for a validated local target. Every connection field is passed
 * explicitly so neither URL parsing differences nor `PGHOST` / `PGPORT` / `PGDATABASE` can redirect it.
 */
export function connectLocalPostgres(config: LocalMigrationConfig): Sql {
	return postgres({
		host: config.hostname,
		port: config.port,
		database: config.database,
		username: config.username || undefined,
		password: config.password || undefined,
		ssl: config.ssl,
		max: 1,
		connect_timeout: 10,
		onnotice: () => {}
	});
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
	const sql = (deps.connect ?? connectLocalPostgres)(config);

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
