/**
 * Shared IPC Data Transfer Objects synchronized with `src-tauri/src/dto.rs`
 * and verified against `tests/contracts/ipc-fixtures.json` in both `cargo test` and `vitest`.
 */

export type ErrorCode =
	| 'UNAUTHORIZED'
	| 'INVALID_CREDENTIALS'
	| 'RATE_LIMITED'
	| 'SETUP_ALREADY_COMPLETED'
	| 'VALIDATION'
	| 'NOT_FOUND'
	| 'DATABASE'
	| 'INCOMPATIBLE_SCHEMA'
	| 'IO'
	| 'EXTERNAL_API'
	| 'INTERNAL';

export interface AppErrorPayload {
	code: ErrorCode;
	message: string;
}

export interface UserProfile {
	id: string;
	email: string;
	displayName: string;
	role: string;
}

export type AuthBootstrapState = 'setup_required' | 'unauthenticated' | 'authenticated';

export interface DevHint {
	email: string;
	password: string;
}

export interface AuthStatusResponse {
	state: AuthBootstrapState;
	user: UserProfile | null;
	devHint: DevHint | null;
}

export interface TodoItem {
	id: string;
	userId: string;
	title: string;
	completed: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface ExportResult {
	exportedCount: number;
	fileName: string | null;
	cancelled: boolean;
}

export interface ImportResult {
	importedCount: number;
	cancelled: boolean;
}

export interface AppInfo {
	version: string;
	buildMode: string;
	databaseStatus: string;
	singleInstanceEnabled: boolean;
}

export interface ExportTodoItem {
	title: string;
	completed: boolean;
}

export interface ExportEnvelope {
	schemaVersion: number;
	exportedAt: string;
	todos: ExportTodoItem[];
}

export type PetStatus = 'available' | 'pending' | 'sold';

export interface PetItem {
	id: string;
	name: string;
	status: PetStatus;
	categoryName: string | null;
}

export interface PetListResponse {
	items: PetItem[];
	totalReceived: number;
	truncated: boolean;
	apiBaseUrl: string;
}

export interface DesktopLocalClient {
	authStatus(): Promise<AuthStatusResponse>;
	setupInitialUser(email: string, displayName: string, password: string): Promise<UserProfile>;
	login(email: string, password: string): Promise<UserProfile>;
	changePassword(currentPassword: string, newPassword: string): Promise<void>;
	logout(): Promise<void>;
	listTodos(): Promise<TodoItem[]>;
	createTodo(title: string): Promise<TodoItem>;
	toggleTodo(id: string, completed: boolean): Promise<TodoItem>;
	updateTodoTitle(id: string, title: string): Promise<TodoItem>;
	deleteTodo(id: string): Promise<void>;
	exportTodosJson(): Promise<ExportResult>;
	importTodosJson(): Promise<ImportResult>;
	listPets(status: PetStatus): Promise<PetListResponse>;
	createPet(name: string, status: PetStatus): Promise<PetItem>;
	updatePet(id: string, name: string, status: PetStatus): Promise<PetItem>;
	deletePet(id: string): Promise<void>;
	getAppInfo(): Promise<AppInfo>;
}

export function isAppError(err: unknown, code?: ErrorCode): err is AppErrorPayload {
	if (!err || typeof err !== 'object' || !('code' in err) || !('message' in err)) {
		return false;
	}
	const payload = err as { code?: unknown; message?: unknown };
	if (typeof payload.code !== 'string' || typeof payload.message !== 'string') {
		return false;
	}
	return code === undefined || payload.code === code;
}

export function extractErrorMessage(err: unknown, fallback: string): string {
	if (err && typeof err === 'object' && 'message' in err) {
		const msg = (err as { message?: unknown }).message;
		if (typeof msg === 'string' && msg.trim().length > 0) return msg;
	}
	if (typeof err === 'string' && err.trim().length > 0) return err;
	return fallback;
}
