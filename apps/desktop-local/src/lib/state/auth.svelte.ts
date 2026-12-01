import { ipcClient } from '#lib/ipc/client.js';
import type { AuthBootstrapState, DevHint, UserProfile } from '#lib/ipc/types.js';

class AuthStore {
	initialized = $state(false);
	loading = $state(false);
	state = $state<AuthBootstrapState>('unauthenticated');
	user = $state<UserProfile | null>(null);
	devHint = $state<DevHint | null>(null);

	async refresh(): Promise<void> {
		this.loading = true;
		try {
			const res = await ipcClient.authStatus();
			this.state = res.state;
			this.user = res.user;
			this.devHint = res.devHint;
			this.initialized = true;
		} finally {
			this.loading = false;
		}
	}

	async setupInitialUser(
		email: string,
		displayName: string,
		password: string
	): Promise<UserProfile> {
		const profile = await ipcClient.setupInitialUser(email, displayName, password);
		this.user = profile;
		this.state = 'authenticated';
		this.devHint = null;
		this.initialized = true;
		return profile;
	}

	async login(email: string, password: string): Promise<UserProfile> {
		const profile = await ipcClient.login(email, password);
		this.user = profile;
		this.state = 'authenticated';
		this.devHint = null;
		this.initialized = true;
		return profile;
	}

	async logout(): Promise<void> {
		await ipcClient.logout();
		await this.refresh();
	}
}

export const authStore = new AuthStore();
