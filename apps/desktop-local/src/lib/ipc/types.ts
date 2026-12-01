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
	getAppInfo(): Promise<AppInfo>;
}

export function extractErrorMessage(err: unknown, fallback: string): string {
	if (err && typeof err === 'object' && 'message' in err) {
		const msg = (err as { message?: unknown }).message;
		if (typeof msg === 'string' && msg.trim().length > 0) return msg;
	}
	if (typeof err === 'string' && err.trim().length > 0) return err;
	return fallback;
}
