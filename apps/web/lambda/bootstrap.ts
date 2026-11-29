import type { Sql } from 'postgres';
import { withSerializationRetry } from '../src/lib/server/light/aws/retry.js';
import type { Dialect } from './migrate.js';

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const IAM_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;

export function quoteRole(role: string): string {
	if (!ROLE_NAME.test(role)) {
		throw new Error(`Invalid database role name "${role}".`);
	}
	return `"${role}"`;
}

export function quoteIamRoleArn(arn: string): string {
	if (!IAM_ROLE_ARN.test(arn)) {
		throw new Error('APP_IAM_ROLE_ARN is not a valid AWS IAM role ARN.');
	}
	return `'${arn}'`;
}

export function quoteLiteral(text: string): string {
	return `'${text.replace(/'/g, "''")}'`;
}

const exec = (sql: Sql, statement: string) => withSerializationRetry(() => sql.unsafe(statement));
const read = <T>(fn: () => Promise<T>) => withSerializationRetry(fn, { readOnly: true });

export interface AppRoleOptions {
	readonly role: string;
	readonly iamRoleArn?: string;
	readonly dialect: Dialect;
}

/**
 * Ensures the least-privilege `app` DB role exists, binds it to `APP_IAM_ROLE_ARN` in
 * Aurora DSQL (`AWS IAM GRANT`), revokes any stale IAM role mappings safely after
 * confirming the current ARN is recorded, and grants `USAGE ON SCHEMA public` only when missing.
 */
export async function ensureAppRole(
	sql: Sql,
	options: AppRoleOptions,
	log: (message: string) => void = console.log
): Promise<void> {
	const role = quoteRole(options.role);
	const [{ found }] = await read(
		() => sql<{ found: boolean }[]>`
			SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${options.role}) AS found
		`
	);

	if (!found) {
		await exec(sql, `CREATE ROLE ${role} WITH LOGIN`);
		log(`bootstrap: created role ${options.role}`);
	}

	if (options.dialect === 'dsql') {
		const iamRoleArn = options.iamRoleArn?.trim();
		if (!iamRoleArn) {
			throw new Error('APP_IAM_ROLE_ARN is required when dialect is "dsql".');
		}
		const arn = quoteIamRoleArn(iamRoleArn);

		const mapped = () =>
			read(
				() => sql<{ arn: string }[]>`
					SELECT arn FROM sys.iam_pg_role_mappings WHERE pg_role_name = ${options.role}
				`
			).then((rows) => rows.map((row) => row.arn));

		// Grant the current IAM role before revoking stale mappings to prevent connection downtime.
		if (!(await mapped()).includes(iamRoleArn)) {
			await exec(sql, `AWS IAM GRANT ${role} TO ${arn}`);
			log(`bootstrap: granted IAM role ${iamRoleArn} to ${options.role}`);
		}

		// Re-read mappings and confirm exact ARN match before revoking any stale mappings.
		const arns = await mapped();
		if (!arns.includes(iamRoleArn)) {
			throw new Error(
				`sys.iam_pg_role_mappings does not contain expected ARN "${iamRoleArn}" (found: ${arns.join(', ') || 'none'}). Stale mappings were not revoked.`
			);
		}

		for (const stale of arns) {
			if (stale === iamRoleArn) continue;
			await exec(sql, `AWS IAM REVOKE ${role} FROM ${quoteLiteral(stale)}`);
			log(`bootstrap: revoked stale IAM role ${stale} from ${options.role}`);
		}
	}

	const [{ usable }] = await read(
		() => sql<{ usable: boolean }[]>`
			SELECT has_schema_privilege(${options.role}, 'public', 'USAGE') AS usable
		`
	);

	if (!usable) {
		await exec(sql, `GRANT USAGE ON SCHEMA public TO ${role}`);
		log(`bootstrap: granted USAGE on schema public to ${options.role}`);
	}
}

/**
 * Grants `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public` to `roleName`
 * only if any public table is missing privileges (avoids unnecessary catalog DDL and OC001 errors).
 */
export async function grantAppTables(
	sql: Sql,
	roleName: string,
	log: (message: string) => void = console.log
): Promise<boolean> {
	const role = quoteRole(roleName);
	const [{ missing }] = await read(
		() => sql<{ missing: boolean }[]>`
			SELECT EXISTS (
				SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
					AND NOT (
						has_table_privilege(${roleName}, c.oid, 'SELECT')
						AND has_table_privilege(${roleName}, c.oid, 'INSERT')
						AND has_table_privilege(${roleName}, c.oid, 'UPDATE')
						AND has_table_privilege(${roleName}, c.oid, 'DELETE')
					)
			) AS missing
		`
	);

	if (!missing) {
		return false;
	}

	await exec(sql, `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
	log(`bootstrap: granted DML privileges on public tables to ${roleName}`);
	return true;
}
