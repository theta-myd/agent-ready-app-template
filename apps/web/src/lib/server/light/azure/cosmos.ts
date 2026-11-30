import { randomUUID } from 'node:crypto';
import https from 'node:https';
import { type Container, CosmosClient, type CosmosClientOptions } from '@azure/cosmos';
import {
	DefaultAzureCredential,
	ManagedIdentityCredential,
	type TokenCredential
} from '@azure/identity';
import { isValidEntityId, type TodoItem } from '../../types.js';
import {
	type AzureLightConfig,
	CosmosUnavailableError,
	formatCosmosError,
	getAzureLightConfig,
	getCosmosStatus
} from './config.js';

export { CosmosUnavailableError, formatCosmosError, getCosmosStatus };

// Official public well-known key published by Microsoft for the local Azure Cosmos DB Emulator only.
// Cloud mode strictly uses keyless Microsoft Entra ID RBAC (disableLocalAuth: true) and never uses keys.
export const COSMOS_EMULATOR_WELL_KNOWN_KEY =
	'C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEHLM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPMbIZnqyMsEcaGQy67XIw/Jw=='; // gitleaks:allow

const LIST_TODOS_LIMIT = 100;

export interface CosmosTodoDocument {
	id: string;
	userId: string;
	title: string;
	completed: boolean;
	createdAt: string;
	updatedAt: string;
}

export function isValidCosmosTodoId(id: string): boolean {
	return isValidEntityId(id);
}

function assertValidUserId(userId: string): string {
	const trimmed = userId.trim();
	if (!trimmed || trimmed.length > 256) {
		throw new Error('Invalid user id.');
	}
	return trimmed;
}

function mapTodoDocument(doc: CosmosTodoDocument): TodoItem {
	return {
		id: String(doc.id),
		title: typeof doc.title === 'string' ? doc.title : '',
		completed: Boolean(doc.completed),
		createdAt: typeof doc.createdAt === 'string' ? doc.createdAt : '',
		updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : ''
	};
}

export function createAzureCredential(clientId: string): TokenCredential {
	return clientId ? new ManagedIdentityCredential(clientId) : new DefaultAzureCredential();
}

export function buildCosmosClientOptions(
	cfg: AzureLightConfig,
	credentialFactory: (clientId: string) => TokenCredential = createAzureCredential
): CosmosClientOptions {
	if (cfg.emulatorEndpointConfigured) {
		const isHttps = cfg.emulatorEndpoint.toLowerCase().startsWith('https://');
		return {
			endpoint: cfg.emulatorEndpoint,
			key: COSMOS_EMULATOR_WELL_KNOWN_KEY,
			connectionPolicy: {
				enableEndpointDiscovery: false
			},
			...(isHttps
				? {
						agent: new https.Agent({
							rejectUnauthorized: false
						})
					}
				: {})
		};
	}

	if (cfg.endpointConfigured) {
		return {
			endpoint: cfg.endpoint,
			aadCredentials: credentialFactory(cfg.clientId)
		};
	}

	throw new CosmosUnavailableError(
		'Azure Cosmos DB is not configured. Set AZURE_COSMOS_EMULATOR_ENDPOINT or AZURE_COSMOS_ENDPOINT in .env.'
	);
}

let cachedClient: CosmosClient | null = null;
let cachedClientKey = '';
let cachedContainerPromise: Promise<Container> | null = null;
let cachedContainerKey = '';

export function getCosmosClient(
	env: Record<string, string | undefined> = process.env,
	credentialFactory: (clientId: string) => TokenCredential = createAzureCredential
): CosmosClient {
	const cfg = getAzureLightConfig(env);
	const mode = cfg.emulatorEndpointConfigured
		? 'emulator'
		: cfg.endpointConfigured
			? 'cloud'
			: 'unconfigured';
	const endpoint = mode === 'emulator' ? cfg.emulatorEndpoint : cfg.endpoint;
	const key = `${mode}|${endpoint}|${cfg.clientId}`;

	if (!cachedClient || cachedClientKey !== key) {
		const options = buildCosmosClientOptions(cfg, credentialFactory);
		const previous = cachedClient;
		if (previous) {
			previous.dispose();
		}
		cachedClient = new CosmosClient(options);
		cachedClientKey = key;
		cachedContainerPromise = null;
		cachedContainerKey = '';
	}

	return cachedClient;
}

export function resetCosmosClient(): void {
	if (cachedClient) {
		cachedClient.dispose();
	}
	cachedClient = null;
	cachedClientKey = '';
	cachedContainerPromise = null;
	cachedContainerKey = '';
}

async function resolveCosmosContainer(
	env: Record<string, string | undefined> = process.env,
	containerOverride?: Container
): Promise<Container> {
	if (containerOverride) {
		return containerOverride;
	}

	const cfg = getAzureLightConfig(env);
	const client = getCosmosClient(env);
	const containerKey = `${cachedClientKey}|${cfg.database}|${cfg.container}`;

	if (cachedContainerPromise && cachedContainerKey === containerKey) {
		return cachedContainerPromise;
	}

	// Cloud mode relies on Bicep-provisioned database/container because Cosmos DB data-plane RBAC
	// (`Cosmos DB Built-in Data Contributor`) intentionally excludes control-plane metadata writes.
	if (!cfg.emulatorEndpointConfigured) {
		const container = client.database(cfg.database).container(cfg.container);
		cachedContainerKey = containerKey;
		cachedContainerPromise = Promise.resolve(container);
		return cachedContainerPromise;
	}

	// Local emulator mode auto-ensures database & `/userId`-partitioned container on first access.
	const initPromise = (async () => {
		const { database } = await client.databases.createIfNotExists({ id: cfg.database });
		const { container } = await database.containers.createIfNotExists({
			id: cfg.container,
			partitionKey: { paths: ['/userId'] }
		});
		return container;
	})();

	cachedContainerKey = containerKey;
	cachedContainerPromise = initPromise.catch((err) => {
		if (cachedContainerPromise === initPromise) {
			cachedContainerPromise = null;
			cachedContainerKey = '';
		}
		throw err;
	});

	return cachedContainerPromise;
}

export async function listTodos(
	userId: string,
	env: Record<string, string | undefined> = process.env,
	containerOverride?: Container
): Promise<TodoItem[]> {
	const validUserId = assertValidUserId(userId);
	const container = await resolveCosmosContainer(env, containerOverride);
	const { resources } = await container.items
		.query<CosmosTodoDocument>(
			{
				query:
					'SELECT * FROM c WHERE c.userId = @userId ORDER BY c.createdAt DESC OFFSET 0 LIMIT @limit',
				parameters: [
					{ name: '@userId', value: validUserId },
					{ name: '@limit', value: LIST_TODOS_LIMIT }
				]
			},
			{
				partitionKey: validUserId,
				maxItemCount: LIST_TODOS_LIMIT
			}
		)
		.fetchAll();

	return resources.map(mapTodoDocument);
}

export async function createTodo(
	userId: string,
	title: string,
	env: Record<string, string | undefined> = process.env,
	containerOverride?: Container
): Promise<TodoItem> {
	const validUserId = assertValidUserId(userId);
	const container = await resolveCosmosContainer(env, containerOverride);
	const id = randomUUID();
	const now = new Date().toISOString();

	const doc: CosmosTodoDocument = {
		id,
		userId: validUserId,
		title,
		completed: false,
		createdAt: now,
		updatedAt: now
	};

	await container.items.create(doc);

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
	containerOverride?: Container
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidCosmosTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const container = await resolveCosmosContainer(env, containerOverride);
	const itemRef = container.item(id, validUserId);
	const { resource } = await itemRef.read<CosmosTodoDocument>();
	if (!resource || resource.userId !== validUserId) {
		throw new Error('Task not found.');
	}

	await itemRef.replace<CosmosTodoDocument>({
		...resource,
		completed,
		updatedAt: new Date().toISOString()
	});
}

export async function updateTodoTitle(
	userId: string,
	id: string,
	title: string,
	env: Record<string, string | undefined> = process.env,
	containerOverride?: Container
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidCosmosTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const container = await resolveCosmosContainer(env, containerOverride);
	const itemRef = container.item(id, validUserId);
	const { resource } = await itemRef.read<CosmosTodoDocument>();
	if (!resource || resource.userId !== validUserId) {
		throw new Error('Task not found.');
	}

	await itemRef.replace<CosmosTodoDocument>({
		...resource,
		title,
		updatedAt: new Date().toISOString()
	});
}

export async function deleteTodo(
	userId: string,
	id: string,
	env: Record<string, string | undefined> = process.env,
	containerOverride?: Container
): Promise<void> {
	const validUserId = assertValidUserId(userId);
	if (!isValidCosmosTodoId(id)) {
		throw new Error('Invalid task id.');
	}
	const container = await resolveCosmosContainer(env, containerOverride);
	await container.item(id, validUserId).delete();
}
