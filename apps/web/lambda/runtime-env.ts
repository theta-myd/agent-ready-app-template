/**
 * Pure runtime environment loader for AWS Lambda Web Functions.
 *
 * Resolves Secrets Manager values and SSM Parameter Store parameters asynchronously
 * after binding `AWS_LAMBDA_HTTP_ENDPOINT`, keeping secrets out of Lambda revision
 * environment variables and CloudFormation templates.
 */

export interface RuntimeSources {
	/** Fetches a secret string from AWS Secrets Manager by ARN or name. */
	secret(id: string): Promise<string>;
	/** Fetches a parameter value from AWS SSM Parameter Store by name. */
	parameter(name: string): Promise<string>;
	/** Generates an Aurora DSQL IAM authentication token (`DbConnectAdmin` for `admin`, else `DbConnect`). */
	dsqlToken(hostname: string, role: string): Promise<string>;
}

/** Fallback local endpoint when `AWS_LAMBDA_HTTP_ENDPOINT` is unset. */
export const LOCAL_ENDPOINT = '127.0.0.1:3000';

/**
 * Parses `AWS_LAMBDA_HTTP_ENDPOINT` (`host:port` or `[ipv6]:port`) into `host` and `port`.
 */
export function listenAddress(endpoint: string | undefined): { host: string; port: string } {
	const value = endpoint?.trim() || LOCAL_ENDPOINT;
	const match = /^\[([^\]]+)\]:(\d+)$/.exec(value) ?? /^([^:[\]]+):(\d+)$/.exec(value);
	if (!match) {
		throw new Error(`AWS_LAMBDA_HTTP_ENDPOINT must be in host:port format (got "${value}").`);
	}
	const port = Number(match[2]);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`AWS_LAMBDA_HTTP_ENDPOINT port is out of range ("${value}").`);
	}
	return { host: match[1], port: String(port) };
}

/**
 * Loads runtime secrets and parameters into a flat env map for `adapter-node` and `apps/web`.
 *
 * Supported remote lookups:
 * - `ORIGIN` <- `ORIGIN_PARAMETER` (SSM)
 * - `COGNITO_CLIENT_ID` <- `COGNITO_CLIENT_ID_PARAMETER` (SSM)
 * - `BETTER_AUTH_SECRET` <- `BETTER_AUTH_SECRET_ARN` or `BETTER_AUTH_SECRET_ID` (Secrets Manager)
 * - `COGNITO_CLIENT_SECRET` <- `COGNITO_CLIENT_SECRET_ARN` or `COGNITO_CLIENT_SECRET_ID` (Secrets Manager)
 * - `GOOGLE_CLIENT_ID` <- `GOOGLE_CLIENT_ID_SECRET_ARN` or `GOOGLE_CLIENT_ID_SECRET_ID` (Secrets Manager)
 * - `GOOGLE_CLIENT_SECRET` <- `GOOGLE_CLIENT_SECRET_ARN` or `GOOGLE_CLIENT_SECRET_ID` (Secrets Manager)
 *
 * Also mirrors resolved `ORIGIN` into `PUBLIC_APP_URL` and `BETTER_AUTH_URL` when unset.
 */
export async function runtimeEnv(
	env: Record<string, string | undefined>,
	sources: RuntimeSources
): Promise<Record<string, string>> {
	const { host, port } = listenAddress(env.AWS_LAMBDA_HTTP_ENDPOINT);

	const read = async (
		key: string,
		from: string | undefined,
		load: (ref: string) => Promise<string>
	): Promise<[string, string] | undefined> => {
		const ref = from?.trim();
		if (!ref) {
			return env[key] === undefined ? undefined : [key, env[key] as string];
		}
		const value = (await load(ref)).trim();
		if (!value) {
			throw new Error(`Resolved empty value for ${key} from "${ref}".`);
		}
		return [key, value];
	};

	const entries = await Promise.all([
		read('ORIGIN', env.ORIGIN_PARAMETER, (name) => sources.parameter(name)),
		read('COGNITO_CLIENT_ID', env.COGNITO_CLIENT_ID_PARAMETER, (name) => sources.parameter(name)),
		read('BETTER_AUTH_SECRET', env.BETTER_AUTH_SECRET_ARN || env.BETTER_AUTH_SECRET_ID, (id) =>
			sources.secret(id)
		),
		read(
			'COGNITO_CLIENT_SECRET',
			env.COGNITO_CLIENT_SECRET_ARN || env.COGNITO_CLIENT_SECRET_ID,
			(id) => sources.secret(id)
		),
		read(
			'GOOGLE_CLIENT_ID',
			env.GOOGLE_CLIENT_ID_SECRET_ARN || env.GOOGLE_CLIENT_ID_SECRET_ID,
			(id) => sources.secret(id)
		),
		read(
			'GOOGLE_CLIENT_SECRET',
			env.GOOGLE_CLIENT_SECRET_ARN || env.GOOGLE_CLIENT_SECRET_ID,
			(id) => sources.secret(id)
		)
	]);

	const resolved: Record<string, string> = {
		HOST: host,
		PORT: port,
		...Object.fromEntries(entries.filter((entry): entry is [string, string] => entry !== undefined))
	};

	if (resolved.ORIGIN) {
		if (!env.PUBLIC_APP_URL?.trim()) {
			resolved.PUBLIC_APP_URL = resolved.ORIGIN;
		}
		if (!env.BETTER_AUTH_URL?.trim()) {
			resolved.BETTER_AUTH_URL = resolved.ORIGIN;
		}
	}

	return resolved;
}

/**
 * Returns an Aurora DSQL IAM token provider function when `DATABASE_AUTH=dsql`.
 */
export function dbTokenProvider(
	env: Record<string, string | undefined>,
	sources: Pick<RuntimeSources, 'dsqlToken'>
): (() => Promise<string>) | undefined {
	if (env.DATABASE_AUTH?.trim().toLowerCase() !== 'dsql') {
		return undefined;
	}
	let url: URL;
	try {
		url = new URL(env.DATABASE_URL ?? '');
	} catch {
		throw new Error(
			'DATABASE_AUTH=dsql requires DATABASE_URL (postgres://<role>@<host>:5432/postgres).'
		);
	}
	const hostname = url.hostname;
	const role = decodeURIComponent(url.username);
	if (!hostname || !role) {
		throw new Error('DATABASE_URL must include both role and hostname when DATABASE_AUTH=dsql.');
	}
	if (url.password) {
		throw new Error('DATABASE_URL must not contain a password when DATABASE_AUTH=dsql.');
	}
	return () => sources.dsqlToken(hostname, role);
}

/**
 * Enforces an overall deadline on a promise (covers SDK retries and credential resolution).
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms.`)), ms);
		timer.unref?.();
	});
	return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
