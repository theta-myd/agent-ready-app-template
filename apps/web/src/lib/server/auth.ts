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

/**
 * Account options of every Better Auth instance of this app (production and E2E).
 *
 * A sign-in never links a provider account to an existing user with the same email: a provider
 * account that is not linked to that user yet is refused (`account_not_linked`). Accounts that are
 * already linked keep working. See "Account Linking & ID-Token Sign-In" in apps/web/README.md
 * before changing this.
 */
export const ACCOUNT_OPTIONS = {
	accountLinking: {
		disableImplicitLinking: true
	}
} satisfies NonNullable<BetterAuthOptions['account']>;

/** Both configurations must carry `ACCOUNT_OPTIONS`; the compiler rejects options without it. */
type AppAuthOptions = BetterAuthOptions & { account: typeof ACCOUNT_OPTIONS };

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
			disableIdTokenSignIn: true,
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
			disableIdTokenSignIn: true,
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
			disableIdTokenSignIn: true,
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

/**
 * Post-logout return path for Cognito Managed Login.
 * Must stay identical to `COGNITO_LOGOUT_PATH` in
 * `infra/aws/light/lib/constructs/cognito-client.ts` and
 * `infra/aws/standard/lib/constructs/cognito-client.ts`.
 */
export const COGNITO_LOGOUT_RETURN_PATH = '/login';

export function buildCognitoLogoutUrl(config: ServerConfig): string | null {
	if (!config.cognitoConfigured || !config.cognitoDomain || !config.cognitoClientId) {
		return null;
	}
	// `env.ts` (`normalizeHostDomain`) strips any scheme and trailing slashes from `COGNITO_DOMAIN`.
	const domain = config.cognitoDomain.trim();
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
		} catch (err) {
			console.warn(
				`[auth] Failed to read stateless account cookie while checking provider "${providerId}"; falling back to database lookup:`,
				err instanceof Error ? err.message : String(err)
			);
		}
	}

	try {
		const accounts = await auth.api.listUserAccounts({ headers });
		if (Array.isArray(accounts) && accounts.some((account) => account.providerId === providerId)) {
			return true;
		}
	} catch (err) {
		if (userId) {
			console.warn(
				`[auth] Failed to list user accounts while checking provider "${providerId}"; falling back to local /login redirect:`,
				err instanceof Error ? err.message : String(err)
			);
		}
	}

	return false;
}

export function buildAuthIpAddressHeaders(config: ServerConfig): string[] {
	return config.ipAddressHeaders && config.ipAddressHeaders.length > 0
		? config.ipAddressHeaders
		: DEFAULT_IP_ADDRESS_HEADERS;
}

/**
 * The options the production and the E2E configuration share. Both instances are built from this
 * one object, so a default set here (the providers, account linking) cannot apply to only one of them.
 */
export function buildSharedAuthOptions(config: ServerConfig) {
	const isDevOrE2e = config.enableE2ePasswordAuth || process.env.NODE_ENV !== 'production';
	return {
		baseURL: config.betterAuthUrl,
		secret: config.betterAuthSecret,
		trustedOrigins: Array.from(
			new Set([
				config.appUrl,
				config.betterAuthUrl,
				...(isDevOrE2e ? ['http://localhost:5173'] : [])
			])
		),
		socialProviders: buildSocialProviders(config),
		account: ACCOUNT_OPTIONS,
		advanced: {
			useSecureCookies: config.betterAuthUrl.startsWith('https://'),
			ipAddress: {
				ipAddressHeaders: buildAuthIpAddressHeaders(config)
			}
		}
	} satisfies AppAuthOptions;
}

async function createAuth(config: ServerConfig): Promise<AuthInstance> {
	assertProductionAuthSecret(config);

	if (cachedSessionStoreClose) {
		const closePrev = cachedSessionStoreClose;
		cachedSessionStoreClose = null;
		await closePrev().catch(() => {});
	}

	const sharedOptions = buildSharedAuthOptions(config);

	if (config.enableE2ePasswordAuth) {
		const { Database } = await import('bun:sqlite');
		const sqlite = new Database(':memory:');

		const options = {
			...sharedOptions,
			database: sqlite,
			emailAndPassword: {
				enabled: true
			},
			session: {
				expiresIn: 60 * 60 * 24 * 7,
				cookieCache: {
					enabled: true,
					maxAge: 60 * 60 * 24 * 7,
					strategy: 'jwe' as const
				}
			}
		} satisfies AppAuthOptions;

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
		...sharedOptions,
		...(sessionStore.database ? { database: sessionStore.database } : {}),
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
	} satisfies AppAuthOptions;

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
