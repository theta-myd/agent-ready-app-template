import type { ServerConfig } from '../../env.js';
import {
	type LightDatastoreProvider,
	type LightDatastoreStatus,
	UNCONFIGURED_LIGHT_DATASTORE
} from '../../types.js';

export const DEFAULT_COSMOS_DATABASE = 'app';
export const DEFAULT_COSMOS_CONTAINER = 'todos';

export class CosmosUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CosmosUnavailableError';
	}
}

export interface AzureLightConfig {
	readonly lightDatastore: LightDatastoreProvider | '';
	readonly endpoint: string;
	readonly endpointConfigured: boolean;
	readonly emulatorEndpoint: string;
	readonly emulatorEndpointConfigured: boolean;
	readonly database: string;
	readonly container: string;
	readonly clientId: string;
}

const COSMOS_PLACEHOLDER_PREFIXES = [
	'your-cosmos',
	'your-azure',
	'your-account',
	'your-client-id',
	'your-uami',
	'your-'
];

function isNonPlaceholderValue(value: string): boolean {
	if (!value || value.toUpperCase().includes('CHANGE_ME')) {
		return false;
	}
	const lower = value.toLowerCase();
	return !COSMOS_PLACEHOLDER_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function parseCosmosEndpointUrl(
	raw: string,
	allowedProtocols: readonly ('http:' | 'https:')[]
): URL | null {
	if (!raw || raw.toUpperCase().includes('CHANGE_ME')) {
		return null;
	}
	const lower = raw.toLowerCase();
	if (
		lower.startsWith('https://your-') ||
		lower.startsWith('http://your-') ||
		lower.startsWith('your-')
	) {
		return null;
	}

	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}

	if (!allowedProtocols.includes(parsed.protocol as 'http:' | 'https:')) {
		return null;
	}
	if (!parsed.hostname || !isNonPlaceholderValue(parsed.hostname)) {
		return null;
	}
	return parsed;
}

export function getAzureLightConfig(
	env: Record<string, string | undefined> = process.env
): AzureLightConfig {
	const rawDatastore =
		(env.LIGHT_DATASTORE ?? env.LIGHT_DATASTORE_PROVIDER)?.trim().toLowerCase() ?? '';
	const lightDatastore: LightDatastoreProvider | '' =
		rawDatastore === 'cosmos' || rawDatastore === 'dsql' || rawDatastore === 'firestore'
			? rawDatastore
			: '';

	const rawEndpoint = env.AZURE_COSMOS_ENDPOINT?.trim() ?? '';
	const parsedCloudEndpoint = parseCosmosEndpointUrl(rawEndpoint, ['https:']);
	const endpointConfigured = parsedCloudEndpoint !== null;
	const endpoint = endpointConfigured ? rawEndpoint : '';

	const rawEmulatorEndpoint = env.AZURE_COSMOS_EMULATOR_ENDPOINT?.trim() ?? '';
	const parsedEmulatorEndpoint = parseCosmosEndpointUrl(rawEmulatorEndpoint, ['http:', 'https:']);
	const emulatorEndpointConfigured = parsedEmulatorEndpoint !== null;
	const emulatorEndpoint = emulatorEndpointConfigured ? rawEmulatorEndpoint : '';

	const rawDatabase = env.AZURE_COSMOS_DATABASE?.trim() ?? '';
	const database =
		rawDatabase && isNonPlaceholderValue(rawDatabase) ? rawDatabase : DEFAULT_COSMOS_DATABASE;

	const rawContainer = env.AZURE_COSMOS_CONTAINER?.trim() ?? '';
	const container =
		rawContainer && isNonPlaceholderValue(rawContainer) ? rawContainer : DEFAULT_COSMOS_CONTAINER;

	const rawClientId = env.AZURE_CLIENT_ID?.trim() ?? '';
	const clientId = isNonPlaceholderValue(rawClientId) ? rawClientId : '';

	return {
		lightDatastore,
		endpoint,
		endpointConfigured,
		emulatorEndpoint,
		emulatorEndpointConfigured,
		database,
		container,
		clientId
	};
}

export function getCosmosStatus(
	env: Record<string, string | undefined> = process.env
): LightDatastoreStatus {
	const cfg = getAzureLightConfig(env);

	if (cfg.emulatorEndpointConfigured) {
		const parsed = new URL(cfg.emulatorEndpoint);
		return {
			provider: 'cosmos',
			mode: 'emulator',
			projectId: 'cosmos-emulator-local',
			emulatorHost: parsed.host
		};
	}

	if (cfg.endpointConfigured) {
		const parsed = new URL(cfg.endpoint);
		return {
			provider: 'cosmos',
			mode: 'cloud',
			projectId: parsed.hostname,
			emulatorHost: null
		};
	}

	return {
		...UNCONFIGURED_LIGHT_DATASTORE,
		provider: 'cosmos'
	};
}

export function formatCosmosError(
	err: unknown,
	env: Record<string, string | undefined> = process.env
): string {
	if (err instanceof Error && err.name === 'CosmosUnavailableError') {
		return err.message;
	}
	const detail = err instanceof Error ? err.message : String(err);
	const status = getCosmosStatus(env);
	if (status.mode === 'emulator') {
		return `Could not reach the Azure Cosmos DB Emulator. Start it with "docker compose --profile azure-light up -d" (macOS/Linux) or "wslc run -d --rm --name cosmos-emulator -p 127.0.0.1:8081:8081 -p 127.0.0.1:1234:1234 -e PROTOCOL=http -e ENABLE_EXPLORER=true mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:vnext-latest" (Windows). (${detail})`;
	}
	console.error('[cosmos] request failed:', err);
	return 'Azure Cosmos DB request failed. Please try again later.';
}

function isFirestoreConfigured(config: ServerConfig): boolean {
	if (config.firestoreEmulatorHost) {
		return true;
	}
	return (
		Boolean(config.googleCloudProject) &&
		!config.googleCloudProject.startsWith('your-gcp-project-id')
	);
}

/**
 * Selects the Light architecture datastore provider across GCP, AWS, and Azure.
 *
 * Precedence:
 * 1. Explicit `LIGHT_DATASTORE` / `LIGHT_DATASTORE_PROVIDER` (`cosmos` | `dsql` | `firestore`)
 * 2. Azure Cosmos DB configured (`AZURE_COSMOS_EMULATOR_ENDPOINT` or `AZURE_COSMOS_ENDPOINT`)
 * 3. AWS Aurora DSQL (`DATABASE_AUTH=dsql`, or `DATABASE_URL` when Firestore is unconfigured)
 * 4. Default: `'firestore'` (preserves GCP Light compatibility)
 */
export function resolveLightDatastoreProvider(
	config: ServerConfig,
	env: Record<string, string | undefined> = process.env
): LightDatastoreProvider {
	const azure = getAzureLightConfig(env);
	if (azure.lightDatastore) {
		return azure.lightDatastore;
	}
	if (azure.emulatorEndpointConfigured || azure.endpointConfigured) {
		return 'cosmos';
	}
	const rawAuth = env.DATABASE_AUTH?.trim().toLowerCase() ?? '';
	if (rawAuth === 'dsql') {
		return 'dsql';
	}
	const databaseUrl = env.DATABASE_URL?.trim() ?? '';
	const databaseUrlConfigured = databaseUrl.length > 0 && !databaseUrl.includes('CHANGE_ME');
	if (databaseUrlConfigured && !isFirestoreConfigured(config)) {
		return 'dsql';
	}
	return 'firestore';
}
