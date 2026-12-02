import pkg from '../../../package.json';
import type {
	AppErrorPayload,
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

interface MockUser extends UserProfile {
	password: string;
}

const DEFAULT_MOCK_EMAIL = 'demo@example.com';
const DEFAULT_MOCK_PASSWORD = 'demo-local-password';
const DEFAULT_MOCK_NAME = 'Demo User';
const MOCK_PETSTORE_BASE_URL = 'http://127.0.0.1:18080/api/v3 (mock)';
const MAX_PET_NAME_LENGTH = 120;

function makeError(code: AppErrorPayload['code'], message: string): AppErrorPayload {
	return { code, message };
}

/**
 * In-memory mock implementation of `DesktopLocalClient` used ONLY in `DEV` and `test` modes
 * when running outside the Tauri native shell (browser dev server, Vitest, Playwright).
 */
export class MockDesktopLocalClient implements DesktopLocalClient {
	private users: MockUser[] = [];
	private activeUserId: string | null = null;
	private todos: TodoItem[] = [];
	private pets: PetItem[] = [
		{ id: '101', name: 'Mochi', status: 'available', categoryName: 'Dogs' },
		{ id: '102', name: 'Yuzu', status: 'pending', categoryName: 'Cats' },
		{ id: '103', name: 'Sora', status: 'sold', categoryName: 'Birds' }
	];
	private idCounter = 1;
	private petIdCounter = 200;
	private lastExportedJson: Array<{ title: string; completed: boolean }> = [];

	/**
	 * `signedIn` starts the session as the seeded default user (mock screens, so that a screen opens
	 * directly by URL). It has no effect without the seeded user.
	 */
	constructor(options: { seedDefaultUser?: boolean; signedIn?: boolean } = {}) {
		if (options.seedDefaultUser ?? true) {
			const user: MockUser = {
				id: '00000000-0000-4000-8000-000000000001',
				email: DEFAULT_MOCK_EMAIL,
				displayName: DEFAULT_MOCK_NAME,
				role: 'user',
				password: DEFAULT_MOCK_PASSWORD
			};
			this.users.push(user);
			if (options.signedIn) this.activeUserId = user.id;
		}
	}

	private nextId(): string {
		const id = `mock-${this.idCounter}`;
		this.idCounter += 1;
		return id;
	}

	private requireUser(): MockUser {
		const user = this.users.find((u) => u.id === this.activeUserId);
		if (!user) throw makeError('UNAUTHORIZED', 'Authentication required.');
		return user;
	}

	private toProfile(user: MockUser): UserProfile {
		return {
			id: user.id,
			email: user.email,
			displayName: user.displayName,
			role: user.role
		};
	}

	async authStatus(): Promise<AuthStatusResponse> {
		if (this.activeUserId) {
			const user = this.users.find((u) => u.id === this.activeUserId);
			if (user) {
				return { state: 'authenticated', user: this.toProfile(user), devHint: null };
			}
		}
		if (this.users.length === 0) {
			return { state: 'setup_required', user: null, devHint: null };
		}
		const hasDefault = this.users.some((u) => u.email === DEFAULT_MOCK_EMAIL);
		return {
			state: 'unauthenticated',
			user: null,
			devHint: hasDefault ? { email: DEFAULT_MOCK_EMAIL, password: DEFAULT_MOCK_PASSWORD } : null
		};
	}

	async setupInitialUser(
		email: string,
		displayName: string,
		password: string
	): Promise<UserProfile> {
		if (this.users.length > 0) {
			throw makeError(
				'SETUP_ALREADY_COMPLETED',
				'Initial account setup has already been completed.'
			);
		}
		const cleanEmail = email.trim().toLowerCase();
		const cleanName = displayName.trim();
		if (!cleanEmail.includes('@') || !cleanEmail.includes('.')) {
			throw makeError('VALIDATION', 'Enter a valid email address.');
		}
		if (!cleanName) {
			throw makeError('VALIDATION', 'Display name is required.');
		}
		if (password.length < 8) {
			throw makeError('VALIDATION', 'Password must be at least 8 characters.');
		}
		const user: MockUser = {
			id: this.nextId(),
			email: cleanEmail,
			displayName: cleanName,
			role: 'admin',
			password
		};
		this.users.push(user);
		this.activeUserId = user.id;
		return this.toProfile(user);
	}

	async login(email: string, password: string): Promise<UserProfile> {
		const cleanEmail = email.trim().toLowerCase();
		const user = this.users.find((u) => u.email === cleanEmail && u.password === password);
		if (!user) {
			throw makeError('INVALID_CREDENTIALS', 'Invalid email or password.');
		}
		this.activeUserId = user.id;
		return this.toProfile(user);
	}

	async changePassword(currentPassword: string, newPassword: string): Promise<void> {
		const user = this.requireUser();
		if (newPassword.length < 8) {
			throw makeError('VALIDATION', 'Password must be at least 8 characters.');
		}
		if (user.password !== currentPassword) {
			throw makeError('INVALID_CREDENTIALS', 'Invalid email or password.');
		}
		user.password = newPassword;
	}

	async logout(): Promise<void> {
		this.activeUserId = null;
	}

	async listTodos(): Promise<TodoItem[]> {
		const user = this.requireUser();
		return this.todos.filter((t) => t.userId === user.id).map((t) => ({ ...t }));
	}

	async createTodo(title: string): Promise<TodoItem> {
		const user = this.requireUser();
		const clean = title.trim();
		if (!clean) throw makeError('VALIDATION', 'Todo title cannot be empty.');
		if (clean.length > 200) {
			throw makeError('VALIDATION', 'Todo title must be at most 200 characters.');
		}
		const now = new Date().toISOString();
		const todo: TodoItem = {
			id: this.nextId(),
			userId: user.id,
			title: clean,
			completed: false,
			createdAt: now,
			updatedAt: now
		};
		this.todos = [todo, ...this.todos];
		return { ...todo };
	}

	async toggleTodo(id: string, completed: boolean): Promise<TodoItem> {
		const user = this.requireUser();
		const target = this.todos.find((t) => t.id === id && t.userId === user.id);
		if (!target) throw makeError('NOT_FOUND', 'Todo item not found.');
		target.completed = completed;
		target.updatedAt = new Date().toISOString();
		return { ...target };
	}

	async updateTodoTitle(id: string, title: string): Promise<TodoItem> {
		const user = this.requireUser();
		const clean = title.trim();
		if (!clean) throw makeError('VALIDATION', 'Todo title cannot be empty.');
		if (clean.length > 200) {
			throw makeError('VALIDATION', 'Todo title must be at most 200 characters.');
		}
		const target = this.todos.find((t) => t.id === id && t.userId === user.id);
		if (!target) throw makeError('NOT_FOUND', 'Todo item not found.');
		target.title = clean;
		target.updatedAt = new Date().toISOString();
		return { ...target };
	}

	async deleteTodo(id: string): Promise<void> {
		const user = this.requireUser();
		const idx = this.todos.findIndex((t) => t.id === id && t.userId === user.id);
		if (idx === -1) throw makeError('NOT_FOUND', 'Todo item not found.');
		this.todos.splice(idx, 1);
	}

	async exportTodosJson(): Promise<ExportResult> {
		const user = this.requireUser();
		const userTodos = this.todos.filter((t) => t.userId === user.id);
		this.lastExportedJson = userTodos.map((t) => ({ title: t.title, completed: t.completed }));
		return {
			exportedCount: userTodos.length,
			fileName: 'todos-export.json',
			cancelled: false
		};
	}

	async importTodosJson(): Promise<ImportResult> {
		const user = this.requireUser();
		const items =
			this.lastExportedJson.length > 0
				? this.lastExportedJson
				: [{ title: 'Imported mock task', completed: false }];
		const now = new Date().toISOString();
		const created = items.map((item) => ({
			id: this.nextId(),
			userId: user.id,
			title: item.title,
			completed: item.completed,
			createdAt: now,
			updatedAt: now
		}));
		this.todos = [...created, ...this.todos];
		return { importedCount: created.length, cancelled: false };
	}

	async listPets(status: PetStatus): Promise<PetListResponse> {
		this.requireUser();
		const matched = this.pets.filter((pet) => pet.status === status).map((pet) => ({ ...pet }));
		return {
			items: matched,
			totalReceived: matched.length,
			truncated: false,
			apiBaseUrl: MOCK_PETSTORE_BASE_URL
		};
	}

	async createPet(name: string, status: PetStatus): Promise<PetItem> {
		this.requireUser();
		const clean = name.trim();
		if (!clean) throw makeError('VALIDATION', 'Pet name cannot be empty.');
		if (clean.length > MAX_PET_NAME_LENGTH) {
			throw makeError('VALIDATION', `Pet name must be at most ${MAX_PET_NAME_LENGTH} characters.`);
		}
		const id = String(this.petIdCounter);
		this.petIdCounter += 1;
		const created: PetItem = {
			id,
			name: clean,
			status,
			categoryName: null
		};
		this.pets = [created, ...this.pets];
		return { ...created };
	}

	async updatePet(id: string, name: string, status: PetStatus): Promise<PetItem> {
		this.requireUser();
		const cleanId = id.trim();
		if (!/^[1-9]\d*$/.test(cleanId)) {
			throw makeError('VALIDATION', 'Pet ID must be a positive integer.');
		}
		const clean = name.trim();
		if (!clean) throw makeError('VALIDATION', 'Pet name cannot be empty.');
		if (clean.length > MAX_PET_NAME_LENGTH) {
			throw makeError('VALIDATION', `Pet name must be at most ${MAX_PET_NAME_LENGTH} characters.`);
		}
		const target = this.pets.find((pet) => pet.id === cleanId);
		if (!target) throw makeError('NOT_FOUND', 'Pet not found on the external API.');
		target.name = clean;
		target.status = status;
		return { ...target };
	}

	async deletePet(id: string): Promise<void> {
		this.requireUser();
		const cleanId = id.trim();
		if (!/^[1-9]\d*$/.test(cleanId)) {
			throw makeError('VALIDATION', 'Pet ID must be a positive integer.');
		}
		const idx = this.pets.findIndex((pet) => pet.id === cleanId);
		if (idx === -1) throw makeError('NOT_FOUND', 'Pet not found on the external API.');
		this.pets.splice(idx, 1);
	}

	async getAppInfo(): Promise<AppInfo> {
		return {
			version: pkg.version,
			buildMode: 'mock',
			databaseStatus: 'in-memory mock',
			singleInstanceEnabled: false
		};
	}
}
