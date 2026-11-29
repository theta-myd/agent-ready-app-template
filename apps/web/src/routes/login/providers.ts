export type SocialLoginProvider = 'cognito' | 'google';

export interface LoginProviderFlags {
	googleOAuthConfigured: boolean;
	cognitoConfigured: boolean;
	enableE2ePasswordAuth: boolean;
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
	if (flags.googleOAuthConfigured) {
		providers.push('google');
	}

	const hasSocialProvider = providers.length > 0;
	const showSetupNotice = !hasSocialProvider && !flags.enableE2ePasswordAuth;
	const showE2eSeparator = hasSocialProvider && flags.enableE2ePasswordAuth;

	let description = 'Configure an identity provider to sign in';
	if (flags.cognitoConfigured && flags.googleOAuthConfigured) {
		description = 'Sign in with your authorized account';
	} else if (flags.cognitoConfigured) {
		description = 'Sign in with your authorized Cognito account';
	} else if (flags.googleOAuthConfigured) {
		description = 'Sign in with your authorized Google account';
	} else if (flags.enableE2ePasswordAuth) {
		description = 'Sign in with your local E2E test account';
	}

	return {
		providers,
		hasSocialProvider,
		showSetupNotice,
		showE2eSeparator,
		description
	};
}
