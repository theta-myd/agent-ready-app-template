import type { ServerConfig } from '../env.js';
import type {
	ApiCaller,
	BackendAdapter,
	LightDatastoreStatus,
	TodoItem,
	TodosLoadResult
} from '../types.js';
import { resolveLightDatastoreProvider } from './aws/config.js';
import {
	createTodo as createDsqlTodo,
	deleteTodo as deleteDsqlTodo,
	formatDsqlError,
	getDsqlStatus,
	listTodos as listDsqlTodos,
	toggleTodo as toggleDsqlTodo,
	updateTodoTitle as updateDsqlTodoTitle
} from './aws/dsql.js';

function getFirestoreStatusSync(config: ServerConfig): LightDatastoreStatus {
	if (config.firestoreEmulatorHost) {
		return {
			provider: 'firestore',
			mode: 'emulator',
			projectId: config.googleCloudProject || 'agent-ready-app-local',
			emulatorHost: config.firestoreEmulatorHost
		};
	}

	if (config.googleCloudProject && !config.googleCloudProject.startsWith('your-gcp-project-id')) {
		return {
			provider: 'firestore',
			mode: 'cloud',
			projectId: config.googleCloudProject,
			emulatorHost: null
		};
	}

	return {
		provider: 'firestore',
		mode: 'unconfigured',
		projectId: 'not-set',
		emulatorHost: null
	};
}

// Lazy-load the GCP Firestore SDK only when Firestore is active so AWS Lambda Web Functions
// bundles never evaluate `@google-cloud/firestore` (or its gRPC/OpenTelemetry CJS tree) at startup.
const loadFirestoreModule = () => import('./gcp/firestore.js');

/**
 * Light architecture backend adapter.
 *
 * Uses Better Auth in Stateless JWE Cookie mode (0 DB reads per session check) across
 * both GCP (Cloud Firestore under `gcp/firestore.ts`) and AWS (Amazon Aurora DSQL under
 * `aws/dsql.ts`). This entire `light/` directory is removed when initializing a Standard
 * project via `bun run init --variant=standard`.
 */
export const lightBackend: BackendAdapter = {
	variant: 'light',
	authMode: 'stateless',

	async createAuthSessionStore() {
		return {
			authMode: 'stateless',
			cookieCacheEnabled: true
		};
	},

	getHealth(config: ServerConfig) {
		const status = lightBackend.getLightDatastoreStatus(config);
		return {
			status: 'ok',
			architecture: 'light',
			firestore: status.mode
		};
	},

	getLightDatastoreStatus(config: ServerConfig) {
		return resolveLightDatastoreProvider(config) === 'dsql'
			? getDsqlStatus()
			: getFirestoreStatusSync(config);
	},

	async resolveOptionalActiveTenant() {
		return null;
	},

	async loadTodos(
		user: ApiCaller | null,
		_preferredTenantId: string | null | undefined,
		config: ServerConfig
	): Promise<TodosLoadResult> {
		const provider = resolveLightDatastoreProvider(config);
		const datastoreStatus = provider === 'dsql' ? getDsqlStatus() : getFirestoreStatusSync(config);

		if (datastoreStatus.mode === 'unconfigured' || !user) {
			return {
				architecture: 'light',
				firestore: datastoreStatus,
				apiConfigured: false,
				activeTenant: null,
				tenants: [],
				todos: [],
				connectionError: null
			};
		}

		try {
			const todos =
				provider === 'dsql'
					? await listDsqlTodos(user.id)
					: await (await loadFirestoreModule()).listTodos(user.id, config);
			return {
				architecture: 'light',
				firestore: datastoreStatus,
				apiConfigured: false,
				activeTenant: null,
				tenants: [],
				todos,
				connectionError: null
			};
		} catch (err) {
			return {
				architecture: 'light',
				firestore: datastoreStatus,
				apiConfigured: false,
				activeTenant: null,
				tenants: [],
				todos: [],
				connectionError: lightBackend.formatError(err, config)
			};
		}
	},

	async createTodo(
		user: ApiCaller,
		title: string,
		_preferredTenantId: string | null | undefined,
		config: ServerConfig
	): Promise<TodoItem> {
		if (resolveLightDatastoreProvider(config) === 'dsql') {
			return createDsqlTodo(user.id, title);
		}
		const { createTodo } = await loadFirestoreModule();
		return createTodo(user.id, title, config);
	},

	async toggleTodo(
		user: ApiCaller,
		id: string,
		completed: boolean,
		_preferredTenantId: string | null | undefined,
		config: ServerConfig
	): Promise<void> {
		if (resolveLightDatastoreProvider(config) === 'dsql') {
			await toggleDsqlTodo(user.id, id, completed);
			return;
		}
		const { toggleTodo } = await loadFirestoreModule();
		await toggleTodo(user.id, id, completed, config);
	},

	async updateTodoTitle(
		user: ApiCaller,
		id: string,
		title: string,
		_preferredTenantId: string | null | undefined,
		config: ServerConfig
	): Promise<void> {
		if (resolveLightDatastoreProvider(config) === 'dsql') {
			await updateDsqlTodoTitle(user.id, id, title);
			return;
		}
		const { updateTodoTitle } = await loadFirestoreModule();
		await updateTodoTitle(user.id, id, title, config);
	},

	async deleteTodo(
		user: ApiCaller,
		id: string,
		_preferredTenantId: string | null | undefined,
		config: ServerConfig
	): Promise<void> {
		if (resolveLightDatastoreProvider(config) === 'dsql') {
			await deleteDsqlTodo(user.id, id);
			return;
		}
		const { deleteTodo } = await loadFirestoreModule();
		await deleteTodo(user.id, id, config);
	},

	async verifyTenantSwitch() {
		throw new Error('Tenant switching is only available in Standard architecture mode.');
	},

	formatError(err: unknown, config: ServerConfig): string {
		if (resolveLightDatastoreProvider(config) === 'dsql') {
			return formatDsqlError(err);
		}
		if (err instanceof Error && err.name === 'FirestoreUnavailableError') {
			return err.message;
		}
		const detail = err instanceof Error ? err.message : String(err);
		const firestoreMode = getFirestoreStatusSync(config).mode;
		if (firestoreMode === 'emulator') {
			return `Could not reach the Firestore Emulator. Start it with "docker compose up -d" (macOS/Linux) or "wslc run -d --rm --name firestore-emulator -p 8080:8080 gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators gcloud emulators firestore start --host-port=0.0.0.0:8080" (Windows). (${detail})`;
		}
		console.error('[firestore] request failed:', err);
		return 'Firestore request failed. Please try again later.';
	}
};
