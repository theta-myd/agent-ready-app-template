import { describe, expect, it } from 'vitest';
import { MockDesktopLocalClient } from '../src/lib/ipc/mock-store.js';

describe('MockDesktopLocalClient', () => {
	it('supports First-Time Setup when unseeded and rejects a second setup', async () => {
		const client = new MockDesktopLocalClient({ seedDefaultUser: false });
		expect((await client.authStatus()).state).toBe('setup_required');

		const user = await client.setupInitialUser('admin@acme.test', 'Admin User', 'strong-pass-123');
		expect(user.email).toBe('admin@acme.test');
		expect((await client.authStatus()).state).toBe('authenticated');

		await expect(
			client.setupInitialUser('second@acme.test', 'Second', 'strong-pass-456')
		).rejects.toMatchObject({ code: 'SETUP_ALREADY_COMPLETED' });
	});

	it('starts signed in as the seeded user only when asked to (mock screens)', async () => {
		const signedIn = new MockDesktopLocalClient({ signedIn: true });
		const status = await signedIn.authStatus();
		expect(status.state).toBe('authenticated');
		expect(status.user?.email).toBe('demo@example.com');
		expect(await signedIn.listTodos()).toEqual([]);

		// Signing out works as usual, and the seeded account can sign in again.
		await signedIn.logout();
		expect((await signedIn.authStatus()).state).toBe('unauthenticated');

		// Without the seeded user there is nobody to sign in: First-Time Setup still applies.
		const unseeded = new MockDesktopLocalClient({ seedDefaultUser: false, signedIn: true });
		expect((await unseeded.authStatus()).state).toBe('setup_required');

		// The default is unchanged: signed out.
		expect((await new MockDesktopLocalClient().authStatus()).state).toBe('unauthenticated');
	});

	it('enforces authentication, password change, Todo CRUD, and append-only import', async () => {
		const client = new MockDesktopLocalClient({ seedDefaultUser: true });
		await expect(client.listTodos()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

		const status = await client.authStatus();
		expect(status.state).toBe('unauthenticated');
		if (!status.devHint) {
			throw new Error('Expected seeded devHint');
		}
		expect(status.devHint.email).toBe('demo@example.com');

		await client.login(status.devHint.email, status.devHint.password);

		const created = await client.createTodo('Write unit tests');
		expect(created.completed).toBe(false);

		const toggled = await client.toggleTodo(created.id, true);
		expect(toggled.completed).toBe(true);

		const renamed = await client.updateTodoTitle(created.id, 'Ship desktop release');
		expect(renamed.title).toBe('Ship desktop release');

		const exported = await client.exportTodosJson();
		expect(exported.exportedCount).toBe(1);
		expect(exported.cancelled).toBe(false);

		const imported = await client.importTodosJson();
		expect(imported.importedCount).toBe(1);
		expect((await client.listTodos()).length).toBe(2);

		await client.deleteTodo(created.id);
		expect((await client.listTodos()).length).toBe(1);

		await client.changePassword('demo-local-password', 'new-secure-password');
		await client.logout();

		await expect(client.login('demo@example.com', 'demo-local-password')).rejects.toMatchObject({
			code: 'INVALID_CREDENTIALS'
		});
		const relogged = await client.login('demo@example.com', 'new-secure-password');
		expect(relogged.email).toBe('demo@example.com');
	});

	it('enforces auth, validation, and CRUD on the mocked external Petstore API', async () => {
		const client = new MockDesktopLocalClient({ seedDefaultUser: true });
		await expect(client.listPets('available')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

		await client.login('demo@example.com', 'demo-local-password');

		const initial = await client.listPets('available');
		expect(initial.items.length).toBeGreaterThanOrEqual(1);
		expect(initial.truncated).toBe(false);

		await expect(client.createPet('   ', 'available')).rejects.toMatchObject({
			code: 'VALIDATION'
		});

		const created = await client.createPet('Koma', 'available');
		expect(created.name).toBe('Koma');
		expect(created.status).toBe('available');

		const updated = await client.updatePet(created.id, 'Koma Renamed', 'pending');
		expect(updated.name).toBe('Koma Renamed');
		expect(updated.status).toBe('pending');

		const pendingList = await client.listPets('pending');
		expect(pendingList.items.some((pet) => pet.id === created.id)).toBe(true);

		await client.deletePet(created.id);
		await expect(client.deletePet(created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(client.updatePet('not-a-number', 'Bad', 'sold')).rejects.toMatchObject({
			code: 'VALIDATION'
		});
	});
});
