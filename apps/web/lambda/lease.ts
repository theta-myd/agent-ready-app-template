import type { Sql } from 'postgres';
import { withSerializationRetry } from '../src/lib/server/light/aws/retry.js';

export const LEASE_SCHEMA = 'public';
export const LEASE_TABLE = '__job_lease';

/** Lease duration slightly exceeds the 5-minute Lambda db-job timeout. */
export const LEASE_SECONDS = 330;

/**
 * Executes an idempotent `CREATE ... IF NOT EXISTS` DDL statement, retrying DSQL 40001
 * conflicts and tolerating PostgreSQL concurrent catalog race SQLSTATEs.
 */
export async function createIfAbsent(sql: Sql, statement: string): Promise<void> {
	try {
		await withSerializationRetry(() => sql.unsafe(statement));
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === '23505' || code === '42P06' || code === '42P07' || code === '42710') {
			return;
		}
		throw error;
	}
}

/**
 * Acquires a single-row lease in `public.__job_lease` (Aurora DSQL does not support
 * PostgreSQL advisory locks), executes `fn`, and releases the lease on completion.
 *
 * If lease release fails, the original result or error from `fn` is preserved and the
 * lease expires automatically after `seconds`.
 */
export async function withLease<T>(
	sql: Sql,
	holder: string,
	fn: () => Promise<T>,
	seconds = LEASE_SECONDS,
	log: (message: string) => void = console.error
): Promise<T> {
	await createIfAbsent(
		sql,
		`CREATE TABLE IF NOT EXISTS "${LEASE_SCHEMA}"."${LEASE_TABLE}" (id integer PRIMARY KEY, holder text NOT NULL, expires_at timestamptz NOT NULL)`
	);

	const taken = await withSerializationRetry(
		() => sql`
			INSERT INTO ${sql(LEASE_SCHEMA)}.${sql(LEASE_TABLE)} (id, holder, expires_at)
			VALUES (1, ${holder}, now() + ${seconds}::int * interval '1 second')
			ON CONFLICT (id) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
			WHERE ${sql(LEASE_TABLE)}.expires_at < now()
		`
	);

	if (taken.count !== 1) {
		throw new Error(
			`Another db-job instance holds lease ${LEASE_SCHEMA}.${LEASE_TABLE} (retry after it finishes or after ${seconds}s expiry).`
		);
	}

	let outcome: { ok: true; value: T } | { ok: false; error: unknown };
	try {
		outcome = { ok: true, value: await fn() };
	} catch (error) {
		outcome = { ok: false, error };
	}

	try {
		await withSerializationRetry(
			() => sql`
				DELETE FROM ${sql(LEASE_SCHEMA)}.${sql(LEASE_TABLE)}
				WHERE id = 1 AND holder = ${holder}
			`
		);
	} catch (releaseError) {
		log(
			`Failed to release lease ${LEASE_SCHEMA}.${LEASE_TABLE} (will expire after ${seconds}s): ${String(releaseError)}`
		);
	}

	if (!outcome.ok) {
		throw outcome.error;
	}
	return outcome.value;
}
