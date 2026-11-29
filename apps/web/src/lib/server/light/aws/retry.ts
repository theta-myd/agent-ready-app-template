/**
 * Optimistic concurrency control (OCC) retry helper for Amazon Aurora DSQL
 * and PostgreSQL Repeatable Read / Serializable transactions.
 *
 * Aurora DSQL detects write/schema conflicts at commit time and returns SQLSTATE 40001
 * (OC000 row conflict, OC001 stale schema cache). Retrying idempotent units of work with
 * bounded exponential backoff and equal jitter resolves transient conflicts cleanly.
 */

/** PostgreSQL / Aurora DSQL serialization failure SQLSTATE. */
export const SERIALIZATION_FAILURE = '40001';

/** Error codes proving the query never reached the database server. */
const CONNECT_FAILURES = new Set(['CONNECT_TIMEOUT', 'ECONNREFUSED', '57P03']);

/** Error codes where the connection may have dropped after commit. */
const LOST_CONNECTION = new Set(['CONNECTION_CLOSED', 'ECONNRESET', 'EPIPE', '57P01', '57P02']);

function codesOf(error: unknown): string[] {
	const codes: string[] = [];
	for (let current = error, depth = 0; current && depth < 5; depth++) {
		if (typeof current !== 'object') break;
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string') {
			codes.push(code);
		}
		current = (current as { cause?: unknown }).cause;
	}
	return codes;
}

/** Returns true if the error or its cause chain contains SQLSTATE 40001. */
export function isSerializationFailure(error: unknown): boolean {
	return codesOf(error).includes(SERIALIZATION_FAILURE);
}

/**
 * Classifies connection-drop errors:
 * - `'connect'`: failed before reaching the DB (safe to retry once for reads and writes)
 * - `'lost'`: dropped mid-flight (safe to retry once for read-only operations only)
 */
export function connectionLoss(error: unknown): 'connect' | 'lost' | undefined {
	const codes = codesOf(error);
	if (codes.some((code) => CONNECT_FAILURES.has(code))) return 'connect';
	if (codes.some((code) => LOST_CONNECTION.has(code))) return 'lost';
	return undefined;
}

export interface RetryOptions {
	/** Max retries for SQLSTATE 40001 (excluding the initial attempt). */
	readonly maxRetries?: number;
	readonly baseDelayMs?: number;
	readonly maxDelayMs?: number;
	/** Read-only operations may also retry once on mid-flight connection loss. */
	readonly readOnly?: boolean;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly random?: () => number;
}

export const RETRY_DEFAULTS = {
	maxRetries: 3,
	baseDelayMs: 50,
	maxDelayMs: 5000
} as const;

/**
 * Retries `fn` on SQLSTATE 40001 with bounded exponential backoff + equal jitter,
 * and retries once on connection errors when safe (`connect` failures or `readOnly: true`).
 */
export async function withSerializationRetry<T>(
	fn: () => Promise<T>,
	options: RetryOptions = {}
): Promise<T> {
	const maxRetries = options.maxRetries ?? RETRY_DEFAULTS.maxRetries;
	const baseDelayMs = options.baseDelayMs ?? RETRY_DEFAULTS.baseDelayMs;
	const maxDelayMs = options.maxDelayMs ?? RETRY_DEFAULTS.maxDelayMs;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const random = options.random ?? Math.random;

	let conflicts = 0;
	let reconnected = false;

	for (;;) {
		try {
			return await fn();
		} catch (error) {
			const loss = connectionLoss(error);
			if (loss && !reconnected && (loss === 'connect' || options.readOnly)) {
				reconnected = true;
				continue;
			}
			if (conflicts >= maxRetries || !isSerializationFailure(error)) {
				throw error;
			}
			const delay = Math.min(baseDelayMs * 2 ** conflicts * (0.5 + random() * 0.5), maxDelayMs);
			conflicts += 1;
			await sleep(delay);
		}
	}
}
