import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
	AppErrorPayload,
	AppInfo,
	AuthBootstrapState,
	AuthStatusResponse,
	ErrorCode,
	ExportEnvelope,
	ExportResult,
	ImportResult,
	TodoItem
} from '../src/lib/ipc/types.js';
import fixtures from './contracts/ipc-fixtures.json';

const VALID_AUTH_STATES: ReadonlySet<AuthBootstrapState> = new Set([
	'setup_required',
	'unauthenticated',
	'authenticated'
]);

const VALID_ERROR_CODES: ReadonlySet<ErrorCode> = new Set([
	'UNAUTHORIZED',
	'INVALID_CREDENTIALS',
	'RATE_LIMITED',
	'SETUP_ALREADY_COMPLETED',
	'VALIDATION',
	'NOT_FOUND',
	'DATABASE',
	'INCOMPATIBLE_SCHEMA',
	'IO',
	'INTERNAL'
]);

function assertAuthBootstrapState(value: string): AuthBootstrapState {
	if (!VALID_AUTH_STATES.has(value as AuthBootstrapState)) {
		throw new Error(`Unexpected AuthBootstrapState in fixture: ${value}`);
	}
	return value as AuthBootstrapState;
}

function assertErrorCode(value: string): ErrorCode {
	if (!VALID_ERROR_CODES.has(value as ErrorCode)) {
		throw new Error(`Unexpected ErrorCode in fixture: ${value}`);
	}
	return value as ErrorCode;
}

describe('Shared Rust <-> TypeScript IPC contract fixtures', () => {
	it('matches AuthStatusResponse shapes', () => {
		const setup = {
			...fixtures.authStatusSetupRequired,
			state: assertAuthBootstrapState(fixtures.authStatusSetupRequired.state)
		} satisfies AuthStatusResponse;
		const unauth = {
			...fixtures.authStatusUnauthenticated,
			state: assertAuthBootstrapState(fixtures.authStatusUnauthenticated.state)
		} satisfies AuthStatusResponse;
		const auth = {
			...fixtures.authStatusAuthenticated,
			state: assertAuthBootstrapState(fixtures.authStatusAuthenticated.state)
		} satisfies AuthStatusResponse;

		expect(setup.state).toBe('setup_required');
		expect(setup.user).toBeNull();
		expect(unauth.state).toBe('unauthenticated');
		expect(unauth.devHint?.email).toBe('demo@example.com');
		expect(auth.state).toBe('authenticated');
		expect(auth.user?.displayName).toBe('Demo User');
	});

	it('matches TodoItem, Export/Import, AppInfo, ExportEnvelope, and AppErrorPayload shapes', () => {
		const todo = fixtures.todoItem satisfies TodoItem;
		const exp = fixtures.exportResult satisfies ExportResult;
		const imp = fixtures.importResult satisfies ImportResult;
		const info = fixtures.appInfo satisfies AppInfo;
		const env = fixtures.exportEnvelope satisfies ExportEnvelope;
		const err = {
			...fixtures.appError,
			code: assertErrorCode(fixtures.appError.code)
		} satisfies AppErrorPayload;

		expect(todo.userId).toBeTruthy();
		expect(exp.exportedCount).toBe(2);
		expect(imp.importedCount).toBe(2);
		expect(info.singleInstanceEnabled).toBe(true);
		expect(env.schemaVersion).toBe(1);
		expect(env.todos).toHaveLength(2);
		expect(err.code).toBe('INVALID_CREDENTIALS');
	});

	it('enforces single IPC boundary via Biome noRestrictedImports', () => {
		const biomePath = join(fileURLToPath(new URL('..', import.meta.url)), 'biome.json');
		const biome = JSON.parse(readFileSync(biomePath, 'utf8'));
		const restricted = biome?.linter?.rules?.style?.noRestrictedImports?.options?.paths;
		expect(restricted?.['@tauri-apps/api/core']).toBeTruthy();

		const override = (biome.overrides ?? []).find((entry: { includes?: string[] }) =>
			entry.includes?.includes('src/lib/ipc/client.ts')
		);
		expect(override?.linter?.rules?.style?.noRestrictedImports).toBe('off');
	});
});
