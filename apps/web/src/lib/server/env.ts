import * as env from '$app/env/private';

export type AccessMode = 'open' | 'allowlist';
export type ArchitectureVariant = 'light' | 'standard';

export const DEFAULT_ARCHITECTURE_VARIANT: ArchitectureVariant = 'light';
export const DEFAULT_MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com';

export interface ServerConfig {
	architectureVariant: ArchitectureVariant;
	appUrl: string;
	betterAuthUrl: string;
	betterAuthSecret: string;
	betterAuthSecretConfigured: boolean;
	googleClientId: string;
	googleClientSecret: string;
	googleOAuthConfigured: boolean;
	cognitoClientId?: string;
	cognitoClientSecret?: string;
	cognitoDomain?: string;
	cognitoRegion?: string;
	cognitoUserPoolId?: string;
	cognitoConfigured?: boolean;
	microsoftClientId?: string;
	microsoftClientSecret?: string;
	microsoftTenantId?: string;
	microsoftAuthority?: string;
	microsoftConfigured?: boolean;
	addressHeader?: string;
	ipAddressHeaders?: string[];
	authAccessMode: AccessMode;
	allowedEmails: string[];
	allowedDomains: string[];
	enableE2ePasswordAuth: boolean;
	e2eTestEmail: string;
	e2eTestPassword: string;
	googleCloudProject: string;
	firestoreEmulatorHost: string;
	authDatabaseUrl: string;
	authDatabaseConfigured: boolean;
	apiBaseUrl: string;
	apiConfigured: boolean;
	apiAudience: string;
	internalApiJwtSecret: string;
	internalApiJwtSecretConfigured: boolean;
}

export interface ResolvedServerConfig extends ServerConfig {
	cognitoClientId: string;
	cognitoClientSecret: string;
	cognitoDomain: string;
	cognitoRegion: string;
	cognitoUserPoolId: string;
	cognitoConfigured: boolean;
	microsoftClientId: string;
	microsoftClientSecret: string;
	microsoftTenantId: string;
	microsoftAuthority: string;
	microsoftConfigured: boolean;
	addressHeader: string;
	ipAddressHeaders: string[];
}

const MIN_AUTH_SECRET_LENGTH = 32;
const privateEnv = env as Record<string, string | undefined>;

function readEnv(key: string): string {
	const fromKit = Object.hasOwn(privateEnv, key) ? privateEnv[key]?.trim() : undefined;
	return fromKit || process.env[key]?.trim() || '';
}

function parseCsv(value: string | undefined): string[] {
	if (!value) return [];
	return value
		.split(',')
		.map((item) => item.trim().toLowerCase())
		.filter(Boolean);
}

function stripTrailingSlashes(url: string): string {
	return url.replace(/\/+$/, '');
}

function normalizeHostDomain(raw: string): string {
	return stripTrailingSlashes(raw.trim().replace(/^https?:\/\//i, ''));
}

function isNonPlaceholder(value: string, placeholderPrefixes: string[] = []): boolean {
	if (value.length === 0 || value.includes('CHANGE_ME')) {
		return false;
	}
	const lower = value.toLowerCase();
	return !placeholderPrefixes.some((prefix) => lower.startsWith(prefix));
}

export function getServerConfig(): ResolvedServerConfig {
	const rawVariant = readEnv('ARCHITECTURE_VARIANT').toLowerCase();
	const architectureVariant: ArchitectureVariant =
		rawVariant === 'standard'
			? 'standard'
			: rawVariant === 'light'
				? 'light'
				: DEFAULT_ARCHITECTURE_VARIANT;

	const appUrl = stripTrailingSlashes(
		readEnv('PUBLIC_APP_URL') || readEnv('ORIGIN') || 'http://localhost:5173'
	);
	const betterAuthUrl = stripTrailingSlashes(readEnv('BETTER_AUTH_URL') || appUrl);
	const rawSecret = readEnv('BETTER_AUTH_SECRET');
	const betterAuthSecretConfigured =
		rawSecret.length >= MIN_AUTH_SECRET_LENGTH && !rawSecret.startsWith('CHANGE_ME');
	const betterAuthSecret = rawSecret || 'dev-fallback-secret-do-not-use-in-production-32b';
	const googleClientId = readEnv('GOOGLE_CLIENT_ID');
	const googleClientSecret = readEnv('GOOGLE_CLIENT_SECRET');
	const isRealGoogleId = isNonPlaceholder(googleClientId, ['your-google-client-id']);
	const isRealGoogleSecret = isNonPlaceholder(googleClientSecret);

	const cognitoClientId = readEnv('COGNITO_CLIENT_ID');
	const cognitoClientSecret = readEnv('COGNITO_CLIENT_SECRET');
	const cognitoDomain = normalizeHostDomain(readEnv('COGNITO_DOMAIN'));
	const cognitoRegion = readEnv('COGNITO_REGION');
	const cognitoUserPoolId = readEnv('COGNITO_USER_POOL_ID');
	const cognitoConfigured =
		isNonPlaceholder(cognitoClientId, ['your-cognito']) &&
		isNonPlaceholder(cognitoClientSecret, ['your-cognito']) &&
		isNonPlaceholder(cognitoDomain, ['your-cognito']) &&
		isNonPlaceholder(cognitoRegion, ['your-']) &&
		isNonPlaceholder(cognitoUserPoolId, ['your-cognito']);

	const microsoftPlaceholderPrefixes = ['your-microsoft', 'your-entra', 'your-tenant'];
	const microsoftClientId = readEnv('MICROSOFT_CLIENT_ID');
	const microsoftClientSecret = readEnv('MICROSOFT_CLIENT_SECRET');
	const microsoftTenantId = readEnv('MICROSOFT_TENANT_ID');
	const rawMicrosoftAuthority = stripTrailingSlashes(readEnv('MICROSOFT_AUTHORITY'));
	const microsoftAuthority =
		isNonPlaceholder(rawMicrosoftAuthority) &&
		isNonPlaceholder(normalizeHostDomain(rawMicrosoftAuthority), microsoftPlaceholderPrefixes)
			? rawMicrosoftAuthority
			: DEFAULT_MICROSOFT_AUTHORITY;
	const microsoftConfigured =
		isNonPlaceholder(microsoftClientId, microsoftPlaceholderPrefixes) &&
		isNonPlaceholder(microsoftClientSecret, microsoftPlaceholderPrefixes) &&
		isNonPlaceholder(microsoftTenantId, microsoftPlaceholderPrefixes);

	const addressHeader = readEnv('ADDRESS_HEADER').toLowerCase();
	const ipAddressHeaders = addressHeader
		? Array.from(new Set([addressHeader, 'x-forwarded-for']))
		: ['x-forwarded-for', 'x-client-ip'];

	const rawAccessMode = readEnv('AUTH_ACCESS_MODE').toLowerCase();
	const authAccessMode: AccessMode = rawAccessMode === 'open' ? 'open' : 'allowlist';

	const authDatabaseUrl = readEnv('AUTH_DATABASE_URL');
	const authDatabaseConfigured =
		authDatabaseUrl.length > 0 && !authDatabaseUrl.includes('CHANGE_ME');

	const apiBaseUrl = stripTrailingSlashes(readEnv('API_BASE_URL'));
	const apiConfigured = apiBaseUrl.length > 0 && !apiBaseUrl.includes('CHANGE_ME');
	const rawApiAudience = stripTrailingSlashes(readEnv('API_AUDIENCE'));
	const apiAudience = rawApiAudience || (apiBaseUrl.startsWith('https://') ? apiBaseUrl : '');

	const rawInternalJwtSecret = readEnv('INTERNAL_API_JWT_SECRET');
	const internalApiJwtSecretConfigured =
		rawInternalJwtSecret.length >= MIN_AUTH_SECRET_LENGTH &&
		!rawInternalJwtSecret.startsWith('CHANGE_ME');
	const internalApiJwtSecret =
		rawInternalJwtSecret || 'dev-fallback-internal-jwt-secret-not-for-prod-32b';

	return {
		architectureVariant,
		appUrl,
		betterAuthUrl,
		betterAuthSecret,
		betterAuthSecretConfigured,
		googleClientId,
		googleClientSecret,
		googleOAuthConfigured: isRealGoogleId && isRealGoogleSecret,
		cognitoClientId,
		cognitoClientSecret,
		cognitoDomain,
		cognitoRegion,
		cognitoUserPoolId,
		cognitoConfigured,
		microsoftClientId,
		microsoftClientSecret,
		microsoftTenantId,
		microsoftAuthority,
		microsoftConfigured,
		addressHeader,
		ipAddressHeaders,
		authAccessMode,
		allowedEmails: parseCsv(readEnv('ALLOWED_EMAILS')),
		allowedDomains: parseCsv(readEnv('ALLOWED_DOMAINS')),
		enableE2ePasswordAuth: readEnv('ENABLE_E2E_PASSWORD_AUTH').toLowerCase() === 'true',
		e2eTestEmail: readEnv('E2E_TEST_EMAIL').toLowerCase() || 'e2e@example.com',
		e2eTestPassword: readEnv('E2E_TEST_PASSWORD'),
		googleCloudProject: readEnv('GOOGLE_CLOUD_PROJECT'),
		firestoreEmulatorHost: readEnv('FIRESTORE_EMULATOR_HOST'),
		authDatabaseUrl,
		authDatabaseConfigured,
		apiBaseUrl,
		apiConfigured,
		apiAudience,
		internalApiJwtSecret,
		internalApiJwtSecretConfigured
	};
}

export function assertProductionAuthSecret(
	config: ServerConfig,
	nodeEnv: string | undefined = process.env.NODE_ENV
): void {
	if (nodeEnv !== 'production' || config.enableE2ePasswordAuth) {
		return;
	}

	if (!config.betterAuthSecretConfigured) {
		throw new Error(
			'BETTER_AUTH_SECRET must be set to a random secret of at least 32 characters in production.'
		);
	}

	if (config.architectureVariant === 'standard') {
		if (!config.authDatabaseConfigured) {
			throw new Error(
				'AUTH_DATABASE_URL must be set when ARCHITECTURE_VARIANT=standard in production.'
			);
		}
		if (!config.apiConfigured) {
			throw new Error('API_BASE_URL must be set when ARCHITECTURE_VARIANT=standard in production.');
		}
		if (!config.internalApiJwtSecretConfigured) {
			throw new Error(
				'INTERNAL_API_JWT_SECRET must be set to a random secret of at least 32 characters when ARCHITECTURE_VARIANT=standard in production.'
			);
		}
	}
}
