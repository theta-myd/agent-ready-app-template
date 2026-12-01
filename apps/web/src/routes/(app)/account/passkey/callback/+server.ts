import { error, redirect } from '@sveltejs/kit';
import { getAuth, resolveSignedInCognitoSubject } from '#lib/server/auth.js';
import {
	CognitoPasskeyApiError,
	clearPasskeyCookie,
	exchangePasskeyAuthorizationCode,
	getPasskeyCookieName,
	getPasskeyCookieOptions,
	isPasskeyManagementEnabled,
	PASSKEY_PAGE_PATH,
	readAndVerifyPasskeyStateCookie,
	sealPasskeyTokenCookie,
	validateCognitoPasskeyAccessToken
} from '#lib/server/cognito-passkey.js';
import { getServerConfig } from '#lib/server/env.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies, locals, request, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });

	const config = getServerConfig();
	if (!locals.user || !isPasskeyManagementEnabled(config)) {
		error(404, 'Not Found');
	}

	const auth = await getAuth();
	const cognitoSub = await resolveSignedInCognitoSubject(auth, request.headers, locals.user.id);
	if (!cognitoSub) {
		error(404, 'Not Found');
	}

	const rawStateCookie = cookies.get(getPasskeyCookieName('state', config));
	clearPasskeyCookie(cookies, 'state', config);

	if (url.searchParams.has('error')) {
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	const codes = url.searchParams.getAll('code');
	const states = url.searchParams.getAll('state');
	if (codes.length !== 1 || states.length !== 1 || !codes[0] || !states[0]) {
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	const verifiedState = readAndVerifyPasskeyStateCookie(
		rawStateCookie,
		states[0],
		locals.user.id,
		cognitoSub,
		config
	);
	if (!verifiedState) {
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	let accessToken: string;
	try {
		accessToken = await exchangePasskeyAuthorizationCode(
			codes[0],
			verifiedState.codeVerifier,
			locals.user.id,
			config
		);
	} catch (err) {
		if (err instanceof CognitoPasskeyApiError && err.kind === 'rate_limited') {
			redirect(303, `${PASSKEY_PAGE_PATH}?notice=rate_limited`);
		}
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	const validation = validateCognitoPasskeyAccessToken(accessToken, cognitoSub, config);
	if (!validation.ok) {
		if (validation.reason === 'sub_mismatch') {
			clearPasskeyCookie(cookies, 'token', config);
			redirect(303, `${PASSKEY_PAGE_PATH}?notice=sub_mismatch`);
		}
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	const sealed = sealPasskeyTokenCookie(
		accessToken,
		validation.exp,
		locals.user.id,
		cognitoSub,
		config
	);
	if (!sealed) {
		redirect(303, `${PASSKEY_PAGE_PATH}?notice=auth_failed`);
	}

	cookies.set(
		getPasskeyCookieName('token', config),
		sealed.cookieValue,
		getPasskeyCookieOptions(config, sealed.maxAge)
	);

	redirect(303, PASSKEY_PAGE_PATH);
};
