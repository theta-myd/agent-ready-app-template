import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Container, SqlQuerySpec } from '@azure/cosmos';
import { DefaultAzureCredential, ManagedIdentityCredential } from '@azure/identity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '#lib/server/env.js';
import {
	CosmosUnavailableError,
	DEFAULT_COSMOS_CONTAINER,
	DEFAULT_COSMOS_DATABASE,
	formatCosmosError,
	getAzureLightConfig,
	getCosmosStatus,
	resolveLightDatastoreProvider
} from '#lib/server/light/azure/config.js';
import {
	buildCosmosClientOptions,
	COSMOS_EMULATOR_WELL_KNOWN_KEY,
	type CosmosTodoDocument,
	createAzureCredential,
	createTodo,
	deleteTodo,
	isValidCosmosTodoId,
	listTodos,
	resetCosmosClient,
	toggleTodo,
	updateTodoTitle
} from '#lib/server/light/azure/cosmos.js';
import { lightBackend } from '#lib/server/light/index.js';

function baseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
	return {
		architectureVariant: 'light',
		appUrl: 'http://localhost:5173',
		betterAuthUrl: 'http://localhost:5173',
		betterAuthSecret: 'a'.repeat(32),
		betterAuthSecretConfigured: true,
		googleClientId: '',
		googleClientSecret: '',
		googleOAuthConfigured: false,
		authAccessMode: 'allowlist',
		allowedEmails: [],
		allowedDomains: [],
		enableE2ePasswordAuth: false,
		e2eTestEmail: 'e2e@example.com',
		e2eTestPassword: '',
		googleCloudProject: '',
		firestoreEmulatorHost: '',
		authDatabaseUrl: '',
		authDatabaseConfigured: false,
		apiBaseUrl: '',
		apiConfigured: false,
		apiAudience: '',
		internalApiJwtSecret: 'b'.repeat(32),
		internalApiJwtSecretConfigured: true,
		...overrides
	};
}

interface MockCosmosRecorder {
	container: Container;
	queries: Array<{ spec: SqlQuerySpec; options: Record<string, unknown> | undefined }>;
	createdDocs: CosmosTodoDocument[];
	itemCalls: Array<{
		op: 'read' | 'replace' | 'delete';
		id: string;
		partitionKey: string;
		body?: CosmosTodoDocument;
	}>;
}

function createMockContainer(initialDocs: CosmosTodoDocument[] = []): MockCosmosRecorder {
	const store = new Map<string, CosmosTodoDocument>();
	for (const doc of initialDocs) {
		store.set(`${doc.userId}::${doc.id}`, doc);
	}

	const queries: MockCosmosRecorder['queries'] = [];
	const createdDocs: CosmosTodoDocument[] = [];
	const itemCalls: MockCosmosRecorder['itemCalls'] = [];

	const container = {
		items: {
			query: (spec: SqlQuerySpec, options?: Record<string, unknown>) => {
				queries.push({ spec, options });
				return {
					fetchAll: async () => {
						const partitionKey = String(options?.partitionKey ?? '');
						const resources = Array.from(store.values())
							.filter((doc) => doc.userId === partitionKey)
							.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
						return { resources };
					}
				};
			},
			create: async (doc: CosmosTodoDocument) => {
				createdDocs.push(doc);
				store.set(`${doc.userId}::${doc.id}`, doc);
				return { resource: doc };
			}
		},
		item: (id: string, partitionKey: string) => ({
			read: async () => {
				itemCalls.push({ op: 'read', id, partitionKey });
				return { resource: store.get(`${partitionKey}::${id}`) };
			},
			replace: async (body: CosmosTodoDocument) => {
				itemCalls.push({ op: 'replace', id, partitionKey, body });
				store.set(`${partitionKey}::${id}`, body);
				return { resource: body };
			},
			delete: async () => {
				itemCalls.push({ op: 'delete', id, partitionKey });
				store.delete(`${partitionKey}::${id}`);
				return {};
			}
		})
	} as unknown as Container;

	return { container, queries, createdDocs, itemCalls };
}

describe('Azure Light Cosmos DB config & provider resolution', () => {
	it('parses defaults and rejects placeholders or non-HTTPS cloud endpoints', () => {
		const defaults = getAzureLightConfig({});
		expect(defaults).toEqual({
			lightDatastore: '',
			endpoint: '',
			endpointConfigured: false,
			emulatorEndpoint: '',
			emulatorEndpointConfigured: false,
			database: DEFAULT_COSMOS_DATABASE,
			container: DEFAULT_COSMOS_CONTAINER,
			clientId: ''
		});

		const placeholders = getAzureLightConfig({
			AZURE_COSMOS_ENDPOINT: 'https://your-cosmos-account.documents.azure.com:443/',
			AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://CHANGE_ME:8081',
			AZURE_COSMOS_DATABASE: 'CHANGE_ME',
			AZURE_COSMOS_CONTAINER: 'your-container',
			AZURE_CLIENT_ID: 'your-uami-client-id'
		});
		expect(placeholders.endpointConfigured).toBe(false);
		expect(placeholders.emulatorEndpointConfigured).toBe(false);
		expect(placeholders.database).toBe('app');
		expect(placeholders.container).toBe('todos');
		expect(placeholders.clientId).toBe('');

		// Non-HTTPS cloud endpoint is rejected for security
		const httpCloud = getAzureLightConfig({
			AZURE_COSMOS_ENDPOINT: 'http://my-cosmos.documents.azure.com:443/'
		});
		expect(httpCloud.endpointConfigured).toBe(false);
	});

	it('reports emulator, cloud, and unconfigured Cosmos DB statuses accurately', () => {
		expect(getCosmosStatus({})).toEqual({
			provider: 'cosmos',
			mode: 'unconfigured',
			projectId: 'not-set',
			emulatorHost: null
		});

		expect(
			getCosmosStatus({
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://localhost:8081'
			})
		).toEqual({
			provider: 'cosmos',
			mode: 'emulator',
			projectId: 'cosmos-emulator-local',
			emulatorHost: 'localhost:8081'
		});

		expect(
			getCosmosStatus({
				AZURE_COSMOS_ENDPOINT: 'https://my-app-cosmos.documents.azure.com:443/'
			})
		).toEqual({
			provider: 'cosmos',
			mode: 'cloud',
			projectId: 'my-app-cosmos.documents.azure.com',
			emulatorHost: null
		});

		// Emulator endpoint takes precedence over cloud endpoint for local dev
		expect(
			getCosmosStatus({
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://127.0.0.1:8081',
				AZURE_COSMOS_ENDPOINT: 'https://my-app-cosmos.documents.azure.com:443/'
			})
		).toEqual({
			provider: 'cosmos',
			mode: 'emulator',
			projectId: 'cosmos-emulator-local',
			emulatorHost: '127.0.0.1:8081'
		});
	});

	it('resolves Light datastore provider across cosmos, dsql, and firestore with clear precedence', () => {
		const gcpCfg = baseConfig({ googleCloudProject: 'my-gcp-project' });

		// Explicit LIGHT_DATASTORE / LIGHT_DATASTORE_PROVIDER overrides
		expect(resolveLightDatastoreProvider(gcpCfg, { LIGHT_DATASTORE: 'cosmos' })).toBe('cosmos');
		expect(resolveLightDatastoreProvider(gcpCfg, { LIGHT_DATASTORE_PROVIDER: 'cosmos' })).toBe(
			'cosmos'
		);
		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				LIGHT_DATASTORE: 'firestore',
				AZURE_COSMOS_ENDPOINT: 'https://my-app-cosmos.documents.azure.com:443/'
			})
		).toBe('firestore');
		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				LIGHT_DATASTORE_PROVIDER: 'dsql',
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://localhost:8081'
			})
		).toBe('dsql');

		// Auto-detection from non-placeholder Azure Cosmos endpoints
		expect(
			resolveLightDatastoreProvider(baseConfig({ firestoreEmulatorHost: 'localhost:8080' }), {
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://localhost:8081'
			})
		).toBe('cosmos');
		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				AZURE_COSMOS_ENDPOINT: 'https://my-app-cosmos.documents.azure.com:443/'
			})
		).toBe('cosmos');

		// Placeholder Azure values fall back cleanly to DSQL or Firestore
		expect(
			resolveLightDatastoreProvider(baseConfig({ firestoreEmulatorHost: 'localhost:8080' }), {
				AZURE_COSMOS_ENDPOINT: 'https://your-cosmos-account.documents.azure.com:443/'
			})
		).toBe('firestore');
		expect(
			resolveLightDatastoreProvider(baseConfig(), {
				AZURE_COSMOS_ENDPOINT: 'https://your-cosmos-account.documents.azure.com:443/',
				DATABASE_AUTH: 'dsql',
				DATABASE_URL: 'postgres://app@cluster.dsql.ap-northeast-1.on.aws:5432/postgres'
			})
		).toBe('dsql');
	});
});

describe('Azure Cosmos DB client options (keyless RBAC vs local emulator)', () => {
	afterEach(() => {
		resetCosmosClient();
	});

	it('uses keyless ManagedIdentityCredential when AZURE_CLIENT_ID is set and never sets master key', () => {
		const credential = createAzureCredential('11111111-2222-3333-4444-555555555555');
		expect(credential).toBeInstanceOf(ManagedIdentityCredential);

		const cfg = getAzureLightConfig({
			AZURE_COSMOS_ENDPOINT: 'https://my-prod-cosmos.documents.azure.com:443/',
			AZURE_CLIENT_ID: '11111111-2222-3333-4444-555555555555'
		});
		const factorySpy = vi.fn(() => credential);
		const options = buildCosmosClientOptions(cfg, factorySpy);

		expect(factorySpy).toHaveBeenCalledWith('11111111-2222-3333-4444-555555555555');
		expect(options.endpoint).toBe('https://my-prod-cosmos.documents.azure.com:443/');
		expect(options.aadCredentials).toBe(credential);
		expect(options.key).toBeUndefined();
	});

	it('uses DefaultAzureCredential when AZURE_CLIENT_ID is omitted in cloud mode', () => {
		const credential = createAzureCredential('');
		expect(credential).toBeInstanceOf(DefaultAzureCredential);

		const cfg = getAzureLightConfig({
			AZURE_COSMOS_ENDPOINT: 'https://my-prod-cosmos.documents.azure.com:443/'
		});
		const options = buildCosmosClientOptions(cfg);
		expect(options.endpoint).toBe('https://my-prod-cosmos.documents.azure.com:443/');
		expect(options.aadCredentials).toBeInstanceOf(DefaultAzureCredential);
		expect(options.key).toBeUndefined();
	});

	it('configures emulator mode with well-known key and disables endpoint discovery', () => {
		const httpOptions = buildCosmosClientOptions(
			getAzureLightConfig({
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://localhost:8081'
			})
		);
		expect(httpOptions.endpoint).toBe('http://localhost:8081');
		expect(httpOptions.key).toBe(COSMOS_EMULATOR_WELL_KNOWN_KEY);
		expect(httpOptions.aadCredentials).toBeUndefined();
		expect(httpOptions.connectionPolicy?.enableEndpointDiscovery).toBe(false);
		expect(httpOptions.agent).toBeUndefined();

		const httpsOptions = buildCosmosClientOptions(
			getAzureLightConfig({
				AZURE_COSMOS_EMULATOR_ENDPOINT: 'https://localhost:8081'
			})
		);
		expect(httpsOptions.endpoint).toBe('https://localhost:8081');
		expect(httpsOptions.key).toBe(COSMOS_EMULATOR_WELL_KNOWN_KEY);
		expect(httpsOptions.agent).toBeDefined();
	});

	it('throws CosmosUnavailableError when neither cloud nor emulator endpoint is configured', () => {
		expect(() => buildCosmosClientOptions(getAzureLightConfig({}))).toThrow(CosmosUnavailableError);
	});
});

describe('Azure Cosmos DB Todo CRUD & lightBackend dispatch', () => {
	const originalEnv = { ...process.env };

	beforeEach(() => {
		process.env = { ...originalEnv };
		resetCosmosClient();
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		resetCosmosClient();
	});

	it('validates task IDs and user IDs strictly', async () => {
		expect(isValidCosmosTodoId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
		expect(isValidCosmosTodoId('bad/id')).toBe(false);
		expect(isValidCosmosTodoId('__reserved__')).toBe(false);
		expect(isValidCosmosTodoId('')).toBe(false);

		const { container } = createMockContainer();
		await expect(listTodos('   ', {}, container)).rejects.toThrow('Invalid user id.');
		await expect(toggleTodo('user-1', 'bad/id', true, {}, container)).rejects.toThrow(
			'Invalid task id.'
		);
		await expect(updateTodoTitle('user-1', '__proto__', 'x', {}, container)).rejects.toThrow(
			'Invalid task id.'
		);
		await expect(deleteTodo('user-1', '../escape', {}, container)).rejects.toThrow(
			'Invalid task id.'
		);
	});

	it('enforces single-partition /userId scoping across list, create, toggle, update, and delete', async () => {
		const otherUsersDoc: CosmosTodoDocument = {
			id: 'other-task-1',
			userId: 'user-2',
			title: 'Secret task from user 2',
			completed: false,
			createdAt: '2026-11-30T00:00:00.000Z',
			updatedAt: '2026-11-30T00:00:00.000Z'
		};
		const { container, queries, createdDocs, itemCalls } = createMockContainer([otherUsersDoc]);

		// Create
		const created = await createTodo('user-1', 'Ship Azure Light', {}, container);
		expect(created.title).toBe('Ship Azure Light');
		expect(created.completed).toBe(false);
		expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
		expect(createdDocs[0]?.userId).toBe('user-1');

		// List (single-partition query with maxItemCount: 100)
		const listed = await listTodos('user-1', {}, container);
		expect(listed).toEqual([created]);
		expect(queries[0]?.options).toEqual({
			partitionKey: 'user-1',
			maxItemCount: 100
		});
		expect(queries[0]?.spec.query).toContain('WHERE c.userId = @userId');
		expect(queries[0]?.spec.query).toContain('ORDER BY c.createdAt DESC');
		expect(queries[0]?.spec.parameters).toEqual([
			{ name: '@userId', value: 'user-1' },
			{ name: '@limit', value: 100 }
		]);

		// Cross-user access is blocked by partition key scoping
		await expect(toggleTodo('user-1', otherUsersDoc.id, true, {}, container)).rejects.toThrow(
			'Task not found.'
		);
		await expect(
			updateTodoTitle('user-1', otherUsersDoc.id, 'Hijack', {}, container)
		).rejects.toThrow('Task not found.');

		// Toggle own task
		await toggleTodo('user-1', created.id, true, {}, container);
		const toggleReplace = itemCalls.find((c) => c.op === 'replace');
		expect(toggleReplace?.id).toBe(created.id);
		expect(toggleReplace?.partitionKey).toBe('user-1');
		expect(toggleReplace?.body?.completed).toBe(true);
		expect(toggleReplace?.body?.userId).toBe('user-1');

		// Update title
		await updateTodoTitle('user-1', created.id, 'Ship Azure Light vNext', {}, container);
		const updatedList = await listTodos('user-1', {}, container);
		expect(updatedList[0]?.title).toBe('Ship Azure Light vNext');
		expect(updatedList[0]?.completed).toBe(true);

		// Delete
		await deleteTodo('user-1', created.id, {}, container);
		const deleteCall = itemCalls.find((c) => c.op === 'delete');
		expect(deleteCall).toEqual({ op: 'delete', id: created.id, partitionKey: 'user-1' });
		expect(await listTodos('user-1', {}, container)).toEqual([]);
	});

	it('dispatches lightBackend health, status, and error formatting to Cosmos DB cleanly', async () => {
		process.env.AZURE_COSMOS_ENDPOINT = 'https://my-app-cosmos.documents.azure.com:443/';
		delete process.env.AZURE_COSMOS_EMULATOR_ENDPOINT;

		const cfg = baseConfig();
		expect(lightBackend.authMode).toBe('stateless');
		expect(await lightBackend.createAuthSessionStore(cfg)).toEqual({
			authMode: 'stateless',
			cookieCacheEnabled: true
		});

		const hasGcp = existsSync(resolve(import.meta.dirname, '../../../src/lib/server/light/gcp'));
		const hasAws = existsSync(resolve(import.meta.dirname, '../../../src/lib/server/light/aws'));
		const isOtherSingleCloudInit = hasGcp !== hasAws;

		if (!isOtherSingleCloudInit) {
			expect(lightBackend.getHealth(cfg)).toEqual({
				status: 'ok',
				architecture: 'light',
				firestore: 'cloud'
			});
			expect(lightBackend.getLightDatastoreStatus(cfg)).toEqual({
				provider: 'cosmos',
				mode: 'cloud',
				projectId: 'my-app-cosmos.documents.azure.com',
				emulatorHost: null
			});

			// Cloud errors are sanitized
			const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			const cloudErr = lightBackend.formatError(new Error('Entra token failure internal'), cfg);
			expect(cloudErr).toBe('Azure Cosmos DB request failed. Please try again later.');
			expect(cloudErr).not.toContain('Entra token');
			consoleSpy.mockRestore();
		}

		// Unavailable errors pass through directly
		const unavailErr = formatCosmosError(new CosmosUnavailableError('Not configured'), {});
		expect(unavailErr).toBe('Not configured');

		// Emulator errors include docker compose and Windows wslc instructions
		const emuErr = formatCosmosError(new Error('ECONNREFUSED'), {
			AZURE_COSMOS_EMULATOR_ENDPOINT: 'http://localhost:8081'
		});
		expect(emuErr).toContain('docker compose --profile azure-light up -d');
		expect(emuErr).toContain('wslc run');
		expect(emuErr).toContain('-p 127.0.0.1:8081:8081 -p 127.0.0.1:1234:1234');
		expect(emuErr).toContain('ECONNREFUSED');
	});
});
