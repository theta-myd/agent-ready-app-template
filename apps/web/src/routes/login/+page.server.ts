import { getServerConfig } from '#lib/server/env.js';
import type { PageServerLoad } from './$types';
import { parseLoginCallbackError } from './providers.js';

export const load: PageServerLoad = ({ url }) => {
	const config = getServerConfig();
	return {
		callbackError: parseLoginCallbackError(url.searchParams.get('error')),
		enableE2ePasswordAuth: config.enableE2ePasswordAuth,
		googleOAuthConfigured: config.googleOAuthConfigured,
		cognitoConfigured: config.cognitoConfigured,
		microsoftConfigured: config.microsoftConfigured
	};
};
