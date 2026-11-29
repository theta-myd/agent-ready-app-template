import { randomUUID } from 'node:crypto';
import postgres, { type Sql } from 'postgres';
import type { TodoItem } from '../../types.js';
import { getAwsLightConfig, getDsqlStatus } from './config.js';
import { buildPostgresConnection } from './connection.js';
import { withSerializationRetry } from './retry.js';

export { getDsqlStatus };

export class DsqlUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'DsqlUnavailableError';
	}
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidDsqlTodoId(id: string): boolean {
	return UUID_PATTERN.test(id);
}

function assertValidUserId(userId: string): string {
	const trimmed = userId.trim();
	if (!trimmed || trimmed.length > 256) {
		throw new Error('Invalid user id.');
	}
	return trimmed;
}

interface TodoRow {
	id: string;
	title: string;
	completed: boolean;
	created_at: Date | string;
	updated_at: Date | string;
}

function toIsoString(value: Date | string): string {
	return value instanceof Date ? value.toISOString() : String(value);
}

function mapTodoRow(row: TodoRow): TodoItem {
	return {
		id: String(row.id),
		title: String(row.title),
		completed: Boolean(row.completed),
		createdAt: toIsoString(row.created_at),
		updatedAt: toIsoString(row.updated_at)
	};
}

let cachedClient: Sql | null = null;
let cachedKey = '';

export function getDsqlClient(env: Record<string, string | undefined> = process.env): Sql {
	const cfg = getAwsLightConfig(env);
	if (!cfg.databaseUrlConfigured) {
		throw new DsqlUnavailableError(
			'Aurora DSQL is not configured. Set DATABASE_URL (and DATABASE_AUTH=dsql or local) in .env.'
		);
	}

	const key = `${cfg.databaseUrl}|${cfg.databaseAuth}|${cfg.awsRegion}|${cfg.appStage}`;
	if (!cachedClient || cachedKey !== key) {
		const previous = cachedClient;
		if (previous) {
			void previous.end({ timeout: 1 }).catch(() => {});
		}
		const built = buildPostgresConnection(cfg);
		cachedClient =
			built.mode === 'dsql' ? postgres(built.options) : postgres(built.url, built.options);
		cachedKey = key;
	}

	return cachedClient;
}

export async function closeDsqlClient(): Promise<void> {
	const client = cachedClient;
	cachedClient = null;
	cachedKey = '';
	if (client) {
		await client.end({ timeout: 2 });
	}
}

export async function listTodos(
	userId: string,
	env: Record<string, string | undefined> = process.env,
	sqlOverride?: Sql
): Promise<TodoItem[]> {
	const validUserId = assertValidUserId(userId);
	const sql = sqlOverride ?? getDsqlClient(env);
	const rows = await withSerializationRetry(
		() => sql<TodoRow[]>`
			SELECT id, title, completed, created_at, updated_at
			FROM public.todos
			WHERE user_id = ${validUserId}
			ORDER BY created_at DESC
			LIMIT 50
		`,
		{ readOnly: true }
	);
	return rows.map(mapTodoRow);
}

export async function createTodo(
	userId: string,
	title: string,
	env: Record<string, string | undefined> = process.env,
	sqlOverride?: Sql
): Promise<TodoItem> {
	const validUserId = assertValidUserId(userId);
	const sql = sqlOverride ?? getDsqlClient(env);
	const id = randomUUID();
	const now = new Date().toISOString();

	await withSerializationRetry(
		() => sql`
			INSERT INTO public.todos (id, user_id, title, completed, created_at, updated_at)
			VALUES (${id}, ${validUserId}, ${title}, ${false}, ${now}, ${now})
		`
	);

	return {
		id,
		title,
		completed: false,
		createdAt: now,
		updatedAt: now
	};
}

export async function toggleTodo(
	userId: string,
	id: string,
	completed: boolean,
	env: Record<string, string | undefined> = process.env,
	sqlOverride?: Sql
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidDsqlTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const sql = sqlOverride ?? getDsqlClient(env);
	const now = new Date().toISOString();

	await withSerializationRetry(
		() => sql`
			UPDATE public.todos
			SET completed = ${completed}, updated_at = ${now}
			WHERE id = ${id} AND user_id = ${validUserId}
		`
	);
}

export async function updateTodoTitle(
	userId: string,
	id: string,
	title: string,
	env: Record<string, string | undefined> = process.env,
	sqlOverride?: Sql
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidDsqlTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const sql = sqlOverride ?? getDsqlClient(env);
	const now = new Date().toISOString();

	await withSerializationRetry(
		() => sql`
			UPDATE public.todos
			SET title = ${title}, updated_at = ${now}
			WHERE id = ${id} AND user_id = ${validUserId}
		`
	);
}

export async function deleteTodo(
	userId: string,
	id: string,
	env: Record<string, string | undefined> = process.env,
	sqlOverride?: Sql
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidDsqlTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const sql = sqlOverride ?? getDsqlClient(env);

	await withSerializationRetry(
		() => sql`
			DELETE FROM public.todos
			WHERE id = ${id} AND user_id = ${validUserId}
		`
	);
}

export function formatDsqlError(
	err: unknown,
	env: Record<string, string | undefined> = process.env
): string {
	if (err instanceof DsqlUnavailableError) {
		return err.message;
	}
	const detail = err instanceof Error ? err.message : String(err);
	const status = getDsqlStatus(env);
	if (status.mode === 'emulator') {
		return `Could not reach the local PostgreSQL database. Start it with "docker compose --profile aws-light up -d postgres" (or "--profile standard"). (${detail})`;
	}
	console.error('[dsql] request failed:', err);
	return 'Aurora DSQL request failed. Please try again later.';
}
