import { redirect } from '@sveltejs/kit';
import { getAuth, resolveSignedInCognitoSubject } from '#lib/server/auth.js';
import { getLightDatastoreStatus, resolveOptionalActiveTenant } from '#lib/server/backend.js';
import { isPasskeyManagementEnabled } from '#lib/server/cognito-passkey.js';
import { type ArchitectureVariant, getServerConfig } from '#lib/server/env.js';
import { ACTIVE_TENANT_COOKIE } from '#lib/server/todos-repo.js';
import type { LightDatastoreProvider } from '#lib/server/types.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, cookies, request }) => {
	if (!locals.user) {
		redirect(302, '/login');
	}

	const config = getServerConfig();
	const architectureVariant: ArchitectureVariant = config.architectureVariant ?? 'light';
	const lightDatastoreProvider: LightDatastoreProvider =
		getLightDatastoreStatus(config).provider ?? 'firestore';
	const preferredTenantId = cookies?.get(ACTIVE_TENANT_COOKIE) ?? null;
	const activeTenant = await resolveOptionalActiveTenant(locals.user, preferredTenantId, config);

	let canManagePasskeys = false;
	if (isPasskeyManagementEnabled(config) && request?.headers) {
		const auth = await getAuth();
		const cognitoSub = await resolveSignedInCognitoSubject(auth, request.headers, locals.user.id);
		canManagePasskeys = cognitoSub !== null;
	}

	return {
		user: locals.user,
		architectureVariant,
		lightDatastoreProvider,
		activeTenant,
		canManagePasskeys
	};
};
