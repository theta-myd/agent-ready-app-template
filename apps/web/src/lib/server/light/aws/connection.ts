import type { Options, PostgresType } from 'postgres';
import { type AwsLightConfig, parseDsqlConnectionUrl } from './config.js';

/** Generates a fresh IAM authentication token per Aurora DSQL connection. */
export type TokenProvider = () => Promise<string>;

const TOKEN_PROVIDER_KEY = Symbol.for('agent-ready-app.dsql.token-provider');
type GlobalTokenSlot = typeof globalThis & { [TOKEN_PROVIDER_KEY]?: TokenProvider };

/** Registers a DSQL IAM token provider (used by `lambda/entry.ts` before importing the app handler). */
export function setDsqlTokenProvider(provider: TokenProvider | undefined): void {
	(globalThis as GlobalTokenSlot)[TOKEN_PROVIDER_KEY] = provider;
}

/** Returns the registered DSQL IAM token provider, if any. */
export function getDsqlTokenProvider(): TokenProvider | undefined {
	return (globalThis as GlobalTokenSlot)[TOKEN_PROVIDER_KEY];
}

/** Short-lived token TTL in seconds (token is only validated during connection startup). */
export const DSQL_TOKEN_EXPIRES_SECONDS = 60;

/** Aurora DSQL closes connections at 60 minutes; recycle connections between 30 and 50 minutes. */
export function dsqlMaxLifetimeSeconds(random: () => number = Math.random): number {
	return Math.round(60 * (30 + random() * 20));
}

/** Close idle connections after 5 minutes so frozen Lambda environments do not hold stale sockets. */
export const DSQL_IDLE_TIMEOUT_SECONDS = 300;

export const PLAINTEXT_DB_STAGES = ['local', 'test'] as const;
export const LOCAL_DB_HOSTS = ['127.0.0.1', 'localhost', '::1'] as const;

export interface ConnectTarget {
	readonly host: readonly string[];
	readonly path?: string | false | undefined;
}

export function isLocalDbTarget(target: ConnectTarget): boolean {
	if (target.path) return true;
	return (
		target.host.length > 0 &&
		target.host.every((host) => (LOCAL_DB_HOSTS as readonly string[]).includes(host.toLowerCase()))
	);
}

/**
 * Validates that database TLS verifies both certificate and hostname (`verify-full`).
 * Plaintext is allowed only for local/test stages or loopback targets when `auth !== 'dsql'`.
 */
export function tlsProblem(
	ssl: unknown,
	context: {
		auth?: string | undefined;
		stage?: string | undefined;
		nodeEnv?: string | undefined;
		target: ConnectTarget;
	}
): string | undefined {
	const fix =
		'Use `?sslmode=verify-full` in DATABASE_URL (Amazon Root CA 1 is built into Node.js).';
	if (!ssl || ssl === 'disable') {
		if (context.auth === 'dsql') {
			return `DATABASE_AUTH=dsql requires TLS verification. ${fix}`;
		}
		if (context.stage) {
			if ((PLAINTEXT_DB_STAGES as readonly string[]).includes(context.stage)) {
				return undefined;
			}
			return `Plaintext DB connections are disallowed for APP_STAGE="${context.stage}". ${fix}`;
		}
		if (context.nodeEnv === 'test' || isLocalDbTarget(context.target)) {
			return undefined;
		}
		return `Plaintext DB connections are only allowed for local loopback targets (${LOCAL_DB_HOSTS.join(', ')}). ${fix}`;
	}
	if (ssl === true || ssl === 'true' || ssl === 'verify-full') {
		return undefined;
	}
	if (typeof ssl === 'object') {
		const opts = ssl as { rejectUnauthorized?: unknown; checkServerIdentity?: unknown };
		if (opts.rejectUnauthorized === false || opts.checkServerIdentity !== undefined) {
			return `Database TLS options must verify both certificate and hostname. ${fix}`;
		}
		return undefined;
	}
	return `Unsupported or insecure sslmode "${String(ssl)}". ${fix}`;
}

/**
 * Creates a lazy `@aws-sdk/dsql-signer` token provider for standalone runs outside `lambda/entry.ts`.
 */
export function createFallbackDsqlTokenProvider(
	hostname: string,
	role: string,
	region?: string
): TokenProvider {
	let signerPromise: Promise<{
		getDbConnectAuthToken(): Promise<string>;
		getDbConnectAdminAuthToken(): Promise<string>;
	}> | null = null;

	return async () => {
		if (!signerPromise) {
			signerPromise = import('@aws-sdk/dsql-signer').then(
				({ DsqlSigner }) =>
					new DsqlSigner({
						hostname,
						...(region ? { region } : {}),
						expiresIn: DSQL_TOKEN_EXPIRES_SECONDS
					})
			);
		}
		const signer = await signerPromise;
		return role === 'admin' ? signer.getDbConnectAdminAuthToken() : signer.getDbConnectAuthToken();
	};
}

export type BuiltPostgresConnection =
	| {
			readonly mode: 'dsql';
			readonly options: Options<Record<string, PostgresType>>;
	  }
	| {
			readonly mode: 'local';
			readonly url: string;
			readonly options: Options<Record<string, PostgresType>>;
	  };

/**
 * Builds validated `postgres.js` connection options for either Aurora DSQL (`DATABASE_AUTH=dsql`)
 * or standard/local PostgreSQL 18 (`DATABASE_AUTH=local`).
 */
export function buildPostgresConnection(
	cfg: AwsLightConfig,
	tokenProviderOverride?: TokenProvider
): BuiltPostgresConnection {
	const parsed = parseDsqlConnectionUrl(cfg.databaseUrl);

	if (cfg.databaseAuth === 'dsql') {
		if (!parsed.hostname || !parsed.username) {
			throw new Error(
				'DATABASE_AUTH=dsql requires DATABASE_URL with both username (role) and hostname.'
			);
		}
		if (parsed.password) {
			throw new Error('DATABASE_URL must not embed a password when DATABASE_AUTH=dsql.');
		}
		if (parsed.sslmode && parsed.sslmode !== 'verify-full') {
			throw new Error(
				`DATABASE_AUTH=dsql requires sslmode=verify-full (got sslmode=${parsed.sslmode}).`
			);
		}

		const provider =
			tokenProviderOverride ??
			getDsqlTokenProvider() ??
			createFallbackDsqlTokenProvider(parsed.hostname, parsed.username, cfg.awsRegion || undefined);

		return {
			mode: 'dsql',
			options: {
				host: parsed.hostname,
				port: parsed.port,
				database: parsed.database,
				username: parsed.username,
				password: provider,
				// Verify certificate and hostname using Amazon Root CA 1 in Node's default trust store.
				ssl: 'verify-full',
				max_lifetime: () => dsqlMaxLifetimeSeconds(),
				idle_timeout: DSQL_IDLE_TIMEOUT_SECONDS,
				onnotice: () => {}
			}
		};
	}

	const problem = tlsProblem(parsed.sslmode, {
		auth: cfg.databaseAuth,
		stage: cfg.appStage || undefined,
		nodeEnv: cfg.nodeEnv || undefined,
		target: { host: parsed.hostname ? [parsed.hostname] : [] }
	});
	if (problem) {
		throw new Error(problem);
	}

	return {
		mode: 'local',
		url: cfg.databaseUrl,
		options: {
			onnotice: () => {}
		}
	};
}
