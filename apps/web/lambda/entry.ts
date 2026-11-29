import { setDsqlTokenProvider } from '../src/lib/server/light/aws/connection.js';
import {
	dbTokenProvider,
	listenAddress,
	type RuntimeSources,
	runtimeEnv,
	withDeadline
} from './runtime-env.js';
import { type Handler, retrying, startServer } from './server.js';

/** Overall deadline for loading runtime secrets and parameters before returning 503. */
export const INIT_DEADLINE_MS = 5000;

/** Retry delay after a failed runtime-env bootstrap attempt. */
export const RETRY_AFTER_MS = 1000;

/** Give up and exit after 30 failed bootstrap attempts so Lambda recycles the environment. */
export const MAX_ATTEMPTS = 30;

export interface EntryDeps {
	/** Process environment object mutated with resolved secrets and parameters. */
	env: Record<string, string | undefined>;
	sources: RuntimeSources;
	/** Dynamically imports `./build/handler.js` once env values and token provider are ready. */
	importHandler: () => Promise<Handler>;
	exit: (code: number) => void;
	deadlineMs?: number;
	retryAfterMs?: number;
	maxAttempts?: number;
	requireOrigin?: boolean;
	registerSignal?: boolean;
}

/**
 * Loads runtime config from Secrets Manager & SSM into `deps.env`, registers the DSQL
 * IAM token provider when `DATABASE_AUTH=dsql`, and imports `build/handler.js`.
 *
 * Failures while loading env values reject so `retrying()` can recover on the next attempt.
 * Failures while importing `build/handler.js` call `exit(1)` because ESM caches failed evaluations.
 */
export async function loadHandler(deps: EntryDeps): Promise<Handler> {
	const settings = await withDeadline(
		runtimeEnv(deps.env, deps.sources),
		deps.deadlineMs ?? INIT_DEADLINE_MS,
		'Lambda runtime configuration bootstrap'
	);

	const mustHaveOrigin = deps.requireOrigin ?? Boolean(deps.env.AWS_LAMBDA_FUNCTION_NAME);
	if (mustHaveOrigin && !settings.ORIGIN && !deps.env.PUBLIC_APP_URL?.trim()) {
		throw new Error('ORIGIN is required in AWS Lambda (set ORIGIN or ORIGIN_PARAMETER).');
	}

	Object.assign(deps.env, settings);

	const tokens = dbTokenProvider(deps.env, deps.sources);
	if (tokens) {
		setDsqlTokenProvider(tokens);
	}

	try {
		return await deps.importHandler();
	} catch (error) {
		console.error('lambda entry: failed to import build/handler.js:', error);
		deps.exit(1);
		throw error;
	}
}

/** Parses `KEEP_ALIVE_TIMEOUT` / `HEADERS_TIMEOUT` (seconds) into milliseconds. */
export function timeoutMs(
	env: Record<string, string | undefined>,
	name: string
): number | undefined {
	const value = env[name];
	if (value === undefined || value === '') return undefined;
	const seconds = Number(value);
	if (!Number.isFinite(seconds) || seconds < 0) {
		throw new Error(`${name} must be a non-negative number of seconds (got "${value}").`);
	}
	return seconds * 1000;
}

/** Binds `AWS_LAMBDA_HTTP_ENDPOINT` immediately and bootstraps secrets/handler in the background. */
export function main(deps: EntryDeps) {
	const { host, port } = listenAddress(deps.env.AWS_LAMBDA_HTTP_ENDPOINT);
	const maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS;

	const ready = retrying(() => loadHandler(deps), {
		retryAfterMs: deps.retryAfterMs ?? RETRY_AFTER_MS,
		maxAttempts,
		onFailure: (error, attempts) => {
			console.error(
				`lambda entry: runtime bootstrap failed (attempt ${attempts}/${maxAttempts}; serving 503 until ready):`,
				error
			);
		},
		onGiveUp: () => {
			console.error(
				`lambda entry: runtime bootstrap failed ${maxAttempts} times; exiting to recycle environment.`
			);
			deps.exit(1);
		}
	});

	// Start bootstrapping immediately without waiting for the first HTTP request.
	ready().catch(() => {});

	const server = startServer({
		ready,
		host,
		port: Number(port),
		keepAliveTimeoutMs: timeoutMs(deps.env, 'KEEP_ALIVE_TIMEOUT'),
		headersTimeoutMs: timeoutMs(deps.env, 'HEADERS_TIMEOUT'),
		registerSignal: deps.registerSignal
	});

	return { server, ready };
}
