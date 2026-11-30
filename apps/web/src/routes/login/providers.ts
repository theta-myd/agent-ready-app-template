import { m } from '#lib/paraglide/messages.js';

export type SocialLoginProvider = 'cognito' | 'microsoft' | 'google';

export interface LoginProviderFlags {
	googleOAuthConfigured: boolean;
	cognitoConfigured: boolean;
	microsoftConfigured: boolean;
	enableE2ePasswordAuth: boolean;
}

/**
 * Sign-in errors the login page can explain. Better Auth redirects a failed OAuth callback to the
 * `errorCallbackURL` (`/login`) with `?error=<code>`; every code without its own message is `unknown`.
 */
export type LoginCallbackError = 'account_not_linked' | 'unknown';

/** Reduces the `error` query parameter to a known code, so the page never echoes the raw value. */
export function parseLoginCallbackError(
	value: string | null | undefined
): LoginCallbackError | null {
	if (!value) {
		return null;
	}
	return value === 'account_not_linked' ? 'account_not_linked' : 'unknown';
}

export function getLoginCallbackErrorMessage(error: LoginCallbackError | null): string | null {
	if (!error) {
		return null;
	}
	return error === 'account_not_linked' ? m.login_account_not_linked() : m.login_sign_in_failed();
}

export interface LoginProviderState {
	providers: SocialLoginProvider[];
	hasSocialProvider: boolean;
	showSetupNotice: boolean;
	showE2eSeparator: boolean;
	description: string;
}

export function getLoginProviderState(flags: LoginProviderFlags): LoginProviderState {
	const providers: SocialLoginProvider[] = [];
	if (flags.cognitoConfigured) {
		providers.push('cognito');
	}
	if (flags.microsoftConfigured) {
		providers.push('microsoft');
	}
	if (flags.googleOAuthConfigured) {
		providers.push('google');
	}

	const hasSocialProvider = providers.length > 0;
	const showSetupNotice = !hasSocialProvider && !flags.enableE2ePasswordAuth;
	const showE2eSeparator = hasSocialProvider && flags.enableE2ePasswordAuth;

	let description = m.login_desc_unconfigured();
	if (providers.length > 1) {
		description = m.login_desc_multi();
	} else if (flags.cognitoConfigured) {
		description = m.login_desc_cognito();
	} else if (flags.microsoftConfigured) {
		description = m.login_desc_microsoft();
	} else if (flags.googleOAuthConfigured) {
		description = m.login_desc_google();
	} else if (flags.enableE2ePasswordAuth) {
		description = m.login_desc_e2e();
	}

	return {
		providers,
		hasSocialProvider,
		showSetupNotice,
		showE2eSeparator,
		description
	};
}
