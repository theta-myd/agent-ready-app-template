import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { getAccountCookie, parseCookies } from 'better-auth/cookies';
import { getMigrations } from 'better-auth/db/migration';
import { createAuthSessionStore } from './backend.js';
import {
	assertProductionAuthSecret,
	DEFAULT_MICROSOFT_AUTHORITY,
	getServerConfig,
	type ServerConfig
} from './env.js';

type AuthInstance = ReturnType<typeof betterAuth<BetterAuthOptions>>;

let cachedAuthPromise: Promise<AuthInstance> | null = null;
let cachedModeKey = '';
let cachedSessionStoreClose: (() => Promise<void>) | null = null;

const DEFAULT_IP_ADDRESS_HEADERS = ['x-forwarded-for', 'x-client-ip'];

function isTruthyEmailVerified(value: unknown): boolean {
	if (value === true) return true;
	if (typeof value === 'string') {
		return value.trim().toLowerCase() === 'true';
	}
	return false;
}

function isTruthyMicrosoftEdov(value: unknown): boolean {
	if (value === true || value === 1) return true;
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		return normalized === 'true' || normalized === '1';
	}
	return false;
}

interface MicrosoftEmailClaims {
	email?: string;
	email_verified?: unknown;
	xms_edov?: unknown;
	verified_primary_email?: string[];
	verified_secondary_email?: string[];
}

function isMicrosoftEmailVerified(
	profile: MicrosoftEmailClaims,
	resolvedEmail: string | undefined
): boolean {
	if (!resolvedEmail) {
		return false;
	}

	if (profile.email_verified !== undefined) {
		return isTruthyEmailVerified(profile.email_verified);
	}

	const normalizedEmail = resolvedEmail.toLowerCase();
	const verifiedEmails = [
		...(Array.isArray(profile.verified_primary_email) ? profile.verified_primary_email : []),
		...(Array.isArray(profile.verified_secondary_email) ? profile.verified_secondary_email : [])
	];
	if (
		verifiedEmails.some(
			(candidate) =>
				typeof candidate === 'string' && candidate.trim().toLowerCase() === normalizedEmail
		)
	) {
		return true;
	}

	if (profile.email && isTruthyMicrosoftEdov(profile.xms_edov)) {
		return true;
	}

	return false;
}

export function buildSocialProviders(
	config: ServerConfig
): BetterAuthOptions['socialProviders'] | undefined {
	const providers: NonNullable<BetterAuthOptions['socialProviders']> = {};

	if (config.googleOAuthConfigured) {
		providers.google = {
			clientId: config.googleClientId,
			clientSecret: config.googleClientSecret,
			mapProfileToUser: (profile) => ({
				emailVerified: isTruthyEmailVerified(profile.email_verified)
			})
		};
	}

	if (
		config.cognitoConfigured &&
		config.cognitoClientId &&
		config.cognitoClientSecret &&
		config.cognitoDomain &&
		config.cognitoRegion &&
		config.cognitoUserPoolId
	) {
		providers.cognito = {
			clientId: config.cognitoClientId,
			clientSecret: config.cognitoClientSecret,
			domain: config.cognitoDomain,
			region: config.cognitoRegion,
			userPoolId: config.cognitoUserPoolId,
			requireClientSecret: true,
			mapProfileToUser: (profile) => ({
				emailVerified: isTruthyEmailVerified(profile.email_verified),
				name: profile.name || profile.given_name || profile.username || profile.email
			})
		};
	}

	if (
		config.microsoftConfigured &&
		config.microsoftClientId &&
		config.microsoftClientSecret &&
		config.microsoftTenantId
	) {
		providers.microsoft = {
			clientId: config.microsoftClientId,
			clientSecret: config.microsoftClientSecret,
			tenantId: config.microsoftTenantId,
			authority: config.microsoftAuthority || DEFAULT_MICROSOFT_AUTHORITY,
			prompt: 'select_account',
			mapProfileToUser: (profile) => {
				const email =
					profile.email?.trim() || profile.verified_primary_email?.[0]?.trim() || undefined;
				return {
					...(email ? { email } : {}),
					emailVerified: isMicrosoftEmailVerified(profile, email),
					name: profile.name || profile.given_name || profile.preferred_username || email
				};
			}
		};
	}

	return Object.keys(providers).length > 0 ? providers : undefined;
}

export const COGNITO_LOGOUT_RETURN_PATH = '/login';

export function buildCognitoLogoutUrl(config: ServerConfig): string | null {
	if (!config.cognitoConfigured || !config.cognitoDomain || !config.cognitoClientId) {
		return null;
	}
	const domain = config.cognitoDomain
		.trim()
		.replace(/^https?:\/\//i, '')
		.replace(/\/+$/, '');
	if (!domain) {
		return null;
	}
	const logoutUri = new URL(COGNITO_LOGOUT_RETURN_PATH, config.appUrl).toString();
	const url = new URL(`https://${domain}/logout`);
	url.searchParams.set('client_id', config.cognitoClientId);
	url.searchParams.set('logout_uri', logoutUri);
	return url.toString();
}

export async function hasSignedInProvider(
	auth: Pick<AuthInstance, 'api'> & Partial<Pick<AuthInstance, '$context'>>,
	headers: Headers,
	providerId: string,
	userId?: string
): Promise<boolean> {
	if (auth.$context) {
		try {
			const ctx = await auth.$context;
			if (ctx.options.account?.storeAccountCookie) {
				const parsed = parseCookies(headers.get('cookie') ?? '');
				const accountCookie = await getAccountCookie({
					context: ctx,
					headers,
					getCookie: (name: string) => parsed.get(name) ?? null
				} as unknown as Parameters<typeof getAccountCookie>[0]);
				if (
					accountCookie?.providerId === providerId &&
					(!userId || !accountCookie.userId || accountCookie.userId === userId)
				) {
					return true;
				}
			}
		} catch {
			// Fall through to database account lookup
		}
	}

	try {
		const accounts = await auth.api.listUserAccounts({ headers });
		if (Array.isArray(accounts) && accounts.some((account) => account.providerId === providerId)) {
			return true;
		}
	} catch {
		// Unauthenticated or stateless session without DB rows
	}

	return false;
}

export function buildAuthIpAddressHeaders(config: ServerConfig): string[] {
	return config.ipAddressHeaders && config.ipAddressHeaders.length > 0
		? config.ipAddressHeaders
		: DEFAULT_IP_ADDRESS_HEADERS;
}

async function createAuth(config: ServerConfig): Promise<AuthInstance> {
	assertProductionAuthSecret(config);

	if (cachedSessionStoreClose) {
		const closePrev = cachedSessionStoreClose;
		cachedSessionStoreClose = null;
		await closePrev().catch(() => {});
	}

	const socialProviders = buildSocialProviders(config);
	const ipAddressHeaders = buildAuthIpAddressHeaders(config);

	const isDevOrE2e = config.enableE2ePasswordAuth || process.env.NODE_ENV !== 'production';
	const trustedOrigins = Array.from(
		new Set([config.appUrl, config.betterAuthUrl, ...(isDevOrE2e ? ['http://localhost:5173'] : [])])
	);
	const useSecureCookies = config.betterAuthUrl.startsWith('https://');

	if (config.enableE2ePasswordAuth) {
		const { Database } = await import('bun:sqlite');
		const sqlite = new Database(':memory:');

		const options = {
			baseURL: config.betterAuthUrl,
			secret: config.betterAuthSecret,
			trustedOrigins,
			database: sqlite,
			emailAndPassword: {
				enabled: true
			},
			socialProviders,
			advanced: {
				useSecureCookies,
				ipAddress: {
					ipAddressHeaders
				}
			},
			session: {
				expiresIn: 60 * 60 * 24 * 7,
				cookieCache: {
					enabled: true,
					maxAge: 60 * 60 * 24 * 7,
					strategy: 'jwe' as const
				}
			}
		} satisfies BetterAuthOptions;

		const { runMigrations } = await getMigrations(options);
		await runMigrations();

		const auth = betterAuth(options);

		if (config.e2eTestEmail && config.e2eTestPassword) {
			try {
				await auth.api.signUpEmail({
					body: {
						name: 'Local E2E User',
						email: config.e2eTestEmail,
						password: config.e2eTestPassword
					}
				});
			} catch {
				// Ignore duplicate user error on hot reload
			}
		}

		return auth as unknown as AuthInstance;
	}

	const sessionStore = await createAuthSessionStore(config);
	cachedSessionStoreClose = sessionStore.close ?? null;

	const options: BetterAuthOptions = {
		baseURL: config.betterAuthUrl,
		secret: config.betterAuthSecret,
		trustedOrigins,
		...(sessionStore.database ? { database: sessionStore.database } : {}),
		socialProviders,
		advanced: {
			useSecureCookies,
			ipAddress: {
				ipAddressHeaders
			}
		},
		session: {
			expiresIn: 60 * 60 * 24 * 7,
			cookieCache: sessionStore.cookieCacheEnabled
				? {
						enabled: true,
						maxAge: 60 * 60 * 24 * 7,
						strategy: 'jwe' as const
					}
				: {
						enabled: false
					}
		}
	};

	return betterAuth(options);
}

export async function getAuth(): Promise<AuthInstance> {
	const config = getServerConfig();
	const modeKey = [
		config.architectureVariant,
		config.appUrl,
		config.betterAuthUrl,
		config.betterAuthSecretConfigured,
		config.enableE2ePasswordAuth,
		config.e2eTestEmail,
		config.googleOAuthConfigured,
		config.googleClientId,
		config.cognitoConfigured,
		config.cognitoClientId,
		config.cognitoDomain,
		config.cognitoRegion,
		config.cognitoUserPoolId,
		config.microsoftConfigured,
		config.microsoftClientId,
		config.microsoftTenantId,
		config.microsoftAuthority,
		config.ipAddressHeaders.join(','),
		config.authDatabaseUrl
	].join('|');

	if (!cachedAuthPromise || cachedModeKey !== modeKey) {
		cachedModeKey = modeKey;
		cachedAuthPromise = createAuth(config);
	}

	return cachedAuthPromise;
}
