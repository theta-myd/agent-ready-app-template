/**
 * Single IPC client boundary for `apps/desktop-local`.
 *
 * This is the ONLY file permitted to import `@tauri-apps/api/core` (mechanically enforced
 * via Biome's `noRestrictedImports` rule). Outside the native Tauri shell in `DEV`/`test`
 * mode, calls transparently route to an in-memory `MockDesktopLocalClient` so coding agents,
 * Vitest, and headless Playwright tests can exercise every screen without compiling Rust.
 */
import { invoke } from '@tauri-apps/api/core';
import { MOCK_SIGNED_OUT_PARAM } from '../mock.js';
import { MockDesktopLocalClient } from './mock-store.js';
import type {
	AppInfo,
	AuthStatusResponse,
	DesktopLocalClient,
	ExportResult,
	ImportResult,
	PetItem,
	PetListResponse,
	PetStatus,
	TodoItem,
	UserProfile
} from './types.js';

function isTauriRuntime(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const tauriClient: DesktopLocalClient = {
	authStatus: () => invoke<AuthStatusResponse>('auth_status'),
	setupInitialUser: (email, displayName, password) =>
		invoke<UserProfile>('setup_initial_user', { email, displayName, password }),
	login: (email, password) => invoke<UserProfile>('login', { email, password }),
	changePassword: (currentPassword, newPassword) =>
		invoke<void>('change_password', { currentPassword, newPassword }),
	logout: () => invoke<void>('logout'),
	listTodos: () => invoke<TodoItem[]>('list_todos'),
	createTodo: (title) => invoke<TodoItem>('create_todo', { title }),
	toggleTodo: (id, completed) => invoke<TodoItem>('toggle_todo', { id, completed }),
	updateTodoTitle: (id, title) => invoke<TodoItem>('update_todo_title', { id, title }),
	deleteTodo: (id) => invoke<void>('delete_todo', { id }),
	exportTodosJson: () => invoke<ExportResult>('export_todos_json'),
	importTodosJson: () => invoke<ImportResult>('import_todos_json'),
	listPets: (status: PetStatus) => invoke<PetListResponse>('list_pets', { status }),
	createPet: (name: string, status: PetStatus) => invoke<PetItem>('create_pet', { name, status }),
	updatePet: (id: string, name: string, status: PetStatus) =>
		invoke<PetItem>('update_pet', { id, name, status }),
	deletePet: (id: string) => invoke<void>('delete_pet', { id }),
	getAppInfo: () => invoke<AppInfo>('get_app_info')
};

let activeMockClient: MockDesktopLocalClient | null = null;

function resolveClient(): DesktopLocalClient {
	if (isTauriRuntime()) {
		return tauriClient;
	}
	if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
		if (!activeMockClient) {
			const params =
				typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : undefined;
			const startInSetupMode = params?.get('mockSetup') === '1';
			// Mock screens (see `#lib/mock.ts`): the session lives in memory and every full page load
			// starts a new one, so start signed in as the seeded user and a screen opens directly by URL.
			// `?mockSignedOut=1` opens the screens that are shown signed out.
			const startSignedIn = __MOCK_SCREENS__ && params?.get(MOCK_SIGNED_OUT_PARAM) !== '1';
			activeMockClient = new MockDesktopLocalClient({
				seedDefaultUser: !startInSetupMode,
				signedIn: startSignedIn
			});
		}
		return activeMockClient;
	}
	throw new Error('Tauri IPC runtime is unavailable in this environment.');
}

export const ipcClient: DesktopLocalClient = {
	authStatus: () => resolveClient().authStatus(),
	setupInitialUser: (email, displayName, password) =>
		resolveClient().setupInitialUser(email, displayName, password),
	login: (email, password) => resolveClient().login(email, password),
	changePassword: (currentPassword, newPassword) =>
		resolveClient().changePassword(currentPassword, newPassword),
	logout: () => resolveClient().logout(),
	listTodos: () => resolveClient().listTodos(),
	createTodo: (title) => resolveClient().createTodo(title),
	toggleTodo: (id, completed) => resolveClient().toggleTodo(id, completed),
	updateTodoTitle: (id, title) => resolveClient().updateTodoTitle(id, title),
	deleteTodo: (id) => resolveClient().deleteTodo(id),
	exportTodosJson: () => resolveClient().exportTodosJson(),
	importTodosJson: () => resolveClient().importTodosJson(),
	listPets: (status) => resolveClient().listPets(status),
	createPet: (name, status) => resolveClient().createPet(name, status),
	updatePet: (id, name, status) => resolveClient().updatePet(id, name, status),
	deletePet: (id) => resolveClient().deletePet(id),
	getAppInfo: () => resolveClient().getAppInfo()
};
