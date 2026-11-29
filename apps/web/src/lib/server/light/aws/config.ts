import type { ServerConfig } from '../../env.js';
import { type LightDatastoreStatus, UNCONFIGURED_LIGHT_DATASTORE } from '../../types.js';

export type LightDatastoreProvider = 'firestore' | 'dsql';
export type DatabaseAuthMode = 'dsql' | 'local';

export interface AwsLightConfig {
	readonly lightDatastore: LightDatastoreProvider | '';
	readonly databaseUrl: string;
	readonly databaseUrlConfigured: boolean;
	readonly databaseAuth: DatabaseAuthMode;
	readonly awsRegion: string;
	readonly appStage: string;
	readonly nodeEnv: string;
}

export interface ParsedDsqlUrl {
	readonly hostname: string;
	readonly port: number;
	readonly username: string;
	readonly password: string;
	readonly database: string;
	readonly sslmode: string | null;
}

export function getAwsLightConfig(
	env: Record<string, string | undefined> = process.env
): AwsLightConfig {
	const rawDatastore = env.LIGHT_DATASTORE?.trim().toLowerCase() ?? '';
	const lightDatastore: LightDatastoreProvider | '' =
		rawDatastore === 'dsql' || rawDatastore === 'firestore' ? rawDatastore : '';

	const databaseUrl = env.DATABASE_URL?.trim() ?? '';
	const databaseUrlConfigured = databaseUrl.length > 0 && !databaseUrl.includes('CHANGE_ME');

	const rawAuth = env.DATABASE_AUTH?.trim().toLowerCase() ?? '';
	const databaseAuth: DatabaseAuthMode = rawAuth === 'dsql' ? 'dsql' : 'local';

	const awsRegion = env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim() || '';
	const appStage = env.APP_STAGE?.trim().toLowerCase() ?? '';
	const nodeEnv = env.NODE_ENV?.trim().toLowerCase() ?? '';

	return {
		lightDatastore,
		databaseUrl,
		databaseUrlConfigured,
		databaseAuth,
		awsRegion,
		appStage,
		nodeEnv
	};
}

function isFirestoreConfigured(config: ServerConfig): boolean {
	if (config.firestoreEmulatorHost) {
		return true;
	}
	return (
		Boolean(config.googleCloudProject) &&
		!config.googleCloudProject.startsWith('your-gcp-project-id')
	);
}

/**
 * Selects the Light architecture datastore provider without modifying `env.ts`.
 *
 * Precedence:
 * 1. Explicit `LIGHT_DATASTORE=firestore` or `LIGHT_DATASTORE=dsql`
 * 2. `DATABASE_AUTH=dsql` (Aurora DSQL IAM auth)
 * 3. `DATABASE_URL` configured when Firestore is unconfigured in Light mode
 * 4. Default: `'firestore'` (preserves GCP Light compatibility)
 */
export function resolveLightDatastoreProvider(
	config: ServerConfig,
	env: Record<string, string | undefined> = process.env
): LightDatastoreProvider {
	const aws = getAwsLightConfig(env);
	if (aws.lightDatastore) {
		return aws.lightDatastore;
	}
	if (aws.databaseAuth === 'dsql') {
		return 'dsql';
	}
	if (aws.databaseUrlConfigured && !isFirestoreConfigured(config)) {
		return 'dsql';
	}
	return 'firestore';
}

export function parseDsqlConnectionUrl(databaseUrl: string): ParsedDsqlUrl {
	let url: URL;
	try {
		url = new URL(databaseUrl);
	} catch {
		throw new Error(
			'DATABASE_URL must be a valid PostgreSQL connection URL (postgres://<role>@<host>:5432/postgres).'
		);
	}
	if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
		throw new Error(`DATABASE_URL must use postgres:// or postgresql:// (got ${url.protocol}).`);
	}
	const port = url.port ? Number(url.port) : 5432;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`DATABASE_URL port is out of range (${url.port}).`);
	}
	const database = url.pathname.replace(/^\//, '') || 'postgres';
	const sslmode = url.searchParams.get('sslmode');
	return {
		hostname: url.hostname,
		port,
		username: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
		database: decodeURIComponent(database),
		sslmode: sslmode ? sslmode.trim().toLowerCase() : null
	};
}

export function getDsqlStatus(
	env: Record<string, string | undefined> = process.env
): LightDatastoreStatus {
	const aws = getAwsLightConfig(env);
	if (!aws.databaseUrlConfigured) {
		return {
			...UNCONFIGURED_LIGHT_DATASTORE,
			provider: 'dsql'
		};
	}

	let host = '';
	let port = 5432;
	try {
		const parsed = parseDsqlConnectionUrl(aws.databaseUrl);
		host = parsed.hostname;
		port = parsed.port;
	} catch {
		return {
			...UNCONFIGURED_LIGHT_DATASTORE,
			provider: 'dsql'
		};
	}

	if (aws.databaseAuth === 'dsql') {
		return {
			provider: 'dsql',
			mode: 'cloud',
			projectId: host || 'aurora-dsql',
			emulatorHost: null
		};
	}

	return {
		provider: 'dsql',
		mode: 'emulator',
		projectId: 'aurora-dsql-local',
		emulatorHost: host ? `${host}:${port}` : 'localhost:5432'
	};
}
