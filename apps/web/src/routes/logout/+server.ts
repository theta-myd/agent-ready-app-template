import { buildCognitoLogoutUrl, getAuth, hasSignedInProvider } from '#lib/server/auth.js';
import { buildClearPasskeyCookieHeaders } from '#lib/server/cognito-passkey.js';
import { getServerConfig } from '#lib/server/env.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, locals }) => {
	const config = getServerConfig();
	const auth = await getAuth();
	const cognitoLogoutUrl = buildCognitoLogoutUrl(config);

	const shouldRedirectToCognito =
		cognitoLogoutUrl !== null &&
		(await hasSignedInProvider(auth, request.headers, 'cognito', locals.user?.id));

	const signOutResponse = await auth.api.signOut({
		headers: request.headers,
		asResponse: true
	});

	const headers = new Headers({
		location: shouldRedirectToCognito ? cognitoLogoutUrl : '/login',
		'cache-control': 'no-store'
	});

	for (const cookie of signOutResponse.headers.getSetCookie()) {
		headers.append('set-cookie', cookie);
	}
	for (const cookie of buildClearPasskeyCookieHeaders(config)) {
		headers.append('set-cookie', cookie);
	}

	return new Response(null, {
		status: 303,
		headers
	});
};
