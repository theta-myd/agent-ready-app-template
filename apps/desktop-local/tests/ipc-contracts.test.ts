import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
	AppErrorPayload,
	AppInfo,
	AuthStatusResponse,
	ExportEnvelope,
	ExportResult,
	ImportResult,
	TodoItem
} from '../src/lib/ipc/types.js';
import fixtures from './contracts/ipc-fixtures.json';

describe('Shared Rust <-> TypeScript IPC contract fixtures', () => {
	it('matches AuthStatusResponse shapes', () => {
		const setup: AuthStatusResponse = fixtures.authStatusSetupRequired as AuthStatusResponse;
		const unauth: AuthStatusResponse = fixtures.authStatusUnauthenticated as AuthStatusResponse;
		const auth: AuthStatusResponse = fixtures.authStatusAuthenticated as AuthStatusResponse;

		expect(setup.state).toBe('setup_required');
		expect(setup.user).toBeNull();
		expect(unauth.state).toBe('unauthenticated');
		expect(unauth.devHint?.email).toBe('demo@example.com');
		expect(auth.state).toBe('authenticated');
		expect(auth.user?.displayName).toBe('Demo User');
	});

	it('matches TodoItem, Export/Import, AppInfo, ExportEnvelope, and AppErrorPayload shapes', () => {
		const todo: TodoItem = fixtures.todoItem;
		const exp: ExportResult = fixtures.exportResult;
		const imp: ImportResult = fixtures.importResult;
		const info: AppInfo = fixtures.appInfo;
		const env: ExportEnvelope = fixtures.exportEnvelope;
		const err: AppErrorPayload = fixtures.appError as AppErrorPayload;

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
