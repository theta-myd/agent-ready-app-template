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

export const AUTH_BASE_PATH = '/api/auth';

const CALLBACK_PATH_PREFIX = '/callback/';

/**
 * Static Better Auth subpaths (relative to `AUTH_BASE_PATH`) exposed over HTTP in every mode.
 *
 * - `/sign-in/social`: starts the OAuth authorization code redirect flow from `/login`.
 * - `/error`: Better Auth fallback error page when an OAuth callback has no valid sign-in state.
 *
 * `/get-session` is intentionally omitted: its response carries the session record, including the
 * session token, so it would hand the value of the HttpOnly session cookie to page scripts. The
 * app reads the session on the server (`auth.api.getSession` in `hooks.server.ts`) and has no
 * client-side caller. A project that adds `useSession()` must open it here deliberately.
 *
 * Sign-out is intentionally omitted: browsers submit `POST /logout`, which calls server-side
 * `auth.api.signOut` so Cognito Managed Login logout is never bypassed.
 */
const ALWAYS_ALLOWED_AUTH_PATHS = new Set<string>(['/sign-in/social', '/error']);

/**
 * Better Auth subpaths exposed over HTTP only when `ENABLE_E2E_PASSWORD_AUTH=true`.
 * Local/E2E account seeding uses server-side `auth.api.signUpEmail`, so `/sign-up/email` stays closed.
 */
const E2E_ONLY_ALLOWED_AUTH_PATHS = new Set<string>(['/sign-in/email']);

/**
 * Static Better Auth subpaths disabled in Better Auth's router as defense-in-depth alongside the
 * HTTP allowlist gate in `hooks.server.ts`. Better Auth only checks `disabledPaths` on HTTP
 * requests, so server-side `auth.api.getSession`, `auth.api.signOut`, `auth.api.listUserAccounts`,
 * and `auth.api.signUpEmail` remain callable.
 */
const ALWAYS_DISABLED_AUTH_PATHS = [
	'/account-info',
	'/change-email',
	'/change-password',
	'/delete-user',
	'/delete-user/callback',
	'/get-access-token',
	'/get-session',
	'/link-social',
	'/list-accounts',
	'/list-sessions',
	'/ok',
	'/refresh-token',
	'/request-password-reset',
	'/reset-password',
	'/revoke-other-sessions',
	'/revoke-session',
	'/revoke-sessions',
	'/send-verification-email',
	'/sign-out',
	'/sign-up/email',
	'/unlink-account',
	'/update-session',
	'/update-user',
	'/verify-email',
	'/verify-password'
] as const;

/**
 * Account options of every Better Auth instance of this app (production and E2E).
 *
 * - `encryptOAuthTokens: true` encrypts stored OAuth access/refresh tokens at rest using the
 *   Better Auth secret.
 * - `disableImplicitLinking: true` prevents signing in with an unlinked provider account from
 *   attaching to an existing user with the same email (`account_not_linked`). Already-linked
 *   accounts keep working. See "Account Linking & ID-Token Sign-In" in apps/web/README.md.
 */
export const ACCOUNT_OPTIONS = {
	encryptOAuthTokens: true,
	accountLinking: {
		disableImplicitLinking: true
	}
} satisfies NonNullable<BetterAuthOptions['account']>;

/**
 * Database hooks shared by every Better Auth instance (production and E2E).
 *
 * Better Auth does not encrypt `idToken` under `encryptOAuthTokens`, and none of this template's
 * sign-in or logout flows need the raw provider ID token after the OAuth callback verifies it.
 * Strip `idToken` to `null` before inserting or updating an `account` row while keeping all other
 * fields intact. If a project later adds an OIDC logout flow requiring `id_token_hint`, explicitly
 * exclude only that `providerId` here.
 */
export const AUTH_DATABASE_HOOKS = {
	account: {
		create: {
			before: async (account) => ({
				data: {
					...account,
					idToken: null
				}
			})
		},
		update: {
			before: async (account) => ({
				data: {
					...account,
					idToken: null
				}
			})
		}
	}
} satisfies NonNullable<BetterAuthOptions['databaseHooks']>;

/**
 * Account options of the stateless configuration (no database: the Light variant).
 *
 * Without a database the account lives in the encrypted `account_data` cookie, which the browser
 * sends with every request. Provider tokens in that cookie would be kept on the client rather than
 * protected at rest, and the encrypted form roughly doubles their length, which pushes the request
 * headers towards the limits of proxies and HTTP servers. None of this template's flows read the
 * provider tokens after the OAuth callback, so the stateless configuration keeps them out:
 *
 * - `updateAccountOnSignIn: false` stops Better Auth from merging the fresh tokens of a repeated
 *   sign-in into the cookie (that merge happens before the database hooks run).
 * - `STATELESS_AUTH_DATABASE_HOOKS` removes all three tokens when the account is first created.
 */
export const STATELESS_ACCOUNT_OPTIONS = {
	...ACCOUNT_OPTIONS,
	updateAccountOnSignIn: false
} satisfies NonNullable<BetterAuthOptions['account']>;

/** Database hooks of the stateless configuration: no provider token reaches the account cookie. */
export const STATELESS_AUTH_DATABASE_HOOKS = {
	account: {
		create: {
			before: async (account) => ({
				data: {
					...account,
					accessToken: null,
					refreshToken: null,
					idToken: null
				}
			})
		},
		update: {
			before: async (account) => ({
				data: {
					...account,
					accessToken: null,
					refreshToken: null,
					idToken: null
				}
			})
		}
	}
} satisfies NonNullable<BetterAuthOptions['databaseHooks']>;

/** Both configurations must carry the shared security defaults; the compiler rejects options without them. */
type AppAuthOptions = BetterAuthOptions & {
	account: typeof ACCOUNT_OPTIONS;
	databaseHooks: typeof AUTH_DATABASE_HOOKS;
	disabledPaths: string[];
};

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
 * Must stay identical to `COGNITO_LOGOUT_PATH` in the AWS CDK Cognito client
 * construct (`infra/aws/{light,standard}/lib/constructs/cognito-client.ts`).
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

/**
 * Fail-closed lookup for the signed-in user's Cognito subject (`sub` stored in `accountId`).
 *
 * Unlike `hasSignedInProvider` (which is permissive for logout redirection), this helper requires:
 * - a non-empty `userId`,
 * - on the stateless cookie path (`storeAccountCookie === true`): an account cookie with
 *   `providerId === 'cognito'`, exact `userId` match, and a non-empty `accountId` (no DB fallback),
 * - on the database path: **exactly one** linked `cognito` account belonging to `userId` with a
 *   non-empty `accountId` (0 or >1 fails closed with `null`).
 */
export async function resolveSignedInCognitoSubject(
	auth: Pick<AuthInstance, 'api'> & Partial<Pick<AuthInstance, '$context'>>,
	headers: Headers,
	userId: string | null | undefined
): Promise<string | null> {
	const normalizedUserId = userId?.trim();
	if (!normalizedUserId) {
		return null;
	}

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
				const accountId =
					typeof accountCookie?.accountId === 'string' ? accountCookie.accountId.trim() : '';
				if (
					accountCookie?.providerId === 'cognito' &&
					accountCookie.userId === normalizedUserId &&
					accountId.length > 0
				) {
					return accountId;
				}
				return null;
			}
		} catch (err) {
			console.warn(
				'[auth] Failed to read stateless account cookie while resolving Cognito subject:',
				err instanceof Error ? err.message : String(err)
			);
			return null;
		}
	}

	try {
		const accounts = await auth.api.listUserAccounts({ headers });
		if (!Array.isArray(accounts)) {
			return null;
		}
		const matching = accounts.filter(
			(account) =>
				account.providerId === 'cognito' &&
				account.userId === normalizedUserId &&
				typeof account.accountId === 'string' &&
				account.accountId.trim().length > 0
		);
		if (matching.length !== 1) {
			return null;
		}
		return matching[0].accountId.trim();
	} catch (err) {
		console.warn(
			'[auth] Failed to list user accounts while resolving Cognito subject:',
			err instanceof Error ? err.message : String(err)
		);
		return null;
	}
}

export function buildAuthIpAddressHeaders(config: ServerConfig): string[] {
	return config.ipAddressHeaders && config.ipAddressHeaders.length > 0
		? config.ipAddressHeaders
		: DEFAULT_IP_ADDRESS_HEADERS;
}

export function buildDisabledAuthPaths(config: ServerConfig): string[] {
	return config.enableE2ePasswordAuth
		? [...ALWAYS_DISABLED_AUTH_PATHS]
		: [...ALWAYS_DISABLED_AUTH_PATHS, '/sign-in/email'];
}

/**
 * Explicit HTTP allowlist for `/api/auth/*` enforced in `src/hooks.server.ts` before Better Auth
 * handles a request. Rejects every other path — including parameterized Better Auth routes such as
 * `/api/auth/reset-password/:token` and any new endpoints introduced by future Better Auth upgrades.
 */
export function isAllowedAuthHttpPath(pathname: string, config: ServerConfig): boolean {
	if (!pathname.startsWith(`${AUTH_BASE_PATH}/`)) {
		return false;
	}

	const subpath = pathname.slice(AUTH_BASE_PATH.length);
	if (ALWAYS_ALLOWED_AUTH_PATHS.has(subpath)) {
		return true;
	}

	if (config.enableE2ePasswordAuth && E2E_ONLY_ALLOWED_AUTH_PATHS.has(subpath)) {
		return true;
	}

	if (subpath.startsWith(CALLBACK_PATH_PREFIX)) {
		const provider = subpath.slice(CALLBACK_PATH_PREFIX.length);
		if (!provider || provider.includes('/') || provider.includes('%')) {
			return false;
		}
		const configuredProviders = buildSocialProviders(config);
		return configuredProviders !== undefined && Object.hasOwn(configuredProviders, provider);
	}

	return false;
}

/**
 * The options the production and the E2E configuration share. Both instances are built from this
 * one object, so a default set here (providers, account linking, token protection, disabled paths)
 * cannot apply to only one of them.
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
		databaseHooks: AUTH_DATABASE_HOOKS,
		disabledPaths: buildDisabledAuthPaths(config),
		advanced: {
			useSecureCookies: config.betterAuthUrl.startsWith('https://'),
			ipAddress: {
				ipAddressHeaders: buildAuthIpAddressHeaders(config)
			}
		}
	} satisfies AppAuthOptions;
}

function hasStandardAuthDatabase(config: ServerConfig): boolean {
	return (
		config.architectureVariant === 'standard' &&
		config.authDatabaseConfigured &&
		config.authDatabaseUrl.trim().length > 0
	);
}

/**
 * Returns true when E2E password auth should back Better Auth with the Standard PostgreSQL `auth`
 * schema session store instead of the default in-memory SQLite database. This needs the explicit
 * opt-in `E2E_AUTH_STORE=postgres` (passed only by the Playwright Standard full-stack run), so a
 * Standard deployment or local `.env` with E2E password auth on never runs migrations against, or
 * seeds the fixed E2E accounts into, its auth database.
 */
export function shouldUseStandardE2eSessionStore(config: ServerConfig): boolean {
	return (
		config.enableE2ePasswordAuth &&
		config.e2eAuthStore === 'postgres' &&
		hasStandardAuthDatabase(config)
	);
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
		if (config.e2eAuthStore === 'postgres' && !hasStandardAuthDatabase(config)) {
			throw new Error(
				'E2E_AUTH_STORE=postgres requires ARCHITECTURE_VARIANT=standard and AUTH_DATABASE_URL.'
			);
		}

		let database: BetterAuthOptions['database'];
		let cookieCache: NonNullable<BetterAuthOptions['session']>['cookieCache'];
		let closeSessionStore: (() => Promise<void>) | null = null;

		if (shouldUseStandardE2eSessionStore(config)) {
			const sessionStore = await createAuthSessionStore(config);
			closeSessionStore = sessionStore.close ?? null;
			cachedSessionStoreClose = closeSessionStore;
			database = sessionStore.database;
			cookieCache = sessionStore.cookieCacheEnabled
				? {
						enabled: true,
						maxAge: 60 * 60 * 24 * 7,
						strategy: 'jwe' as const
					}
				: {
						enabled: false
					};
		} else {
			const { Database } = await import('bun:sqlite');
			database = new Database(':memory:');
			cookieCache = {
				enabled: true,
				maxAge: 60 * 60 * 24 * 7,
				strategy: 'jwe' as const
			};
		}

		const options = {
			...sharedOptions,
			...(database ? { database } : {}),
			emailAndPassword: {
				enabled: true
			},
			session: {
				expiresIn: 60 * 60 * 24 * 7,
				cookieCache
			}
		} satisfies AppAuthOptions;

		try {
			const { runMigrations } = await getMigrations(options);
			await runMigrations();

			const auth = betterAuth(options);

			const e2eUsers = [
				{
					name: 'Local E2E User',
					email: config.e2eTestEmail,
					password: config.e2eTestPassword
				},
				...(config.e2eTestEmail2 && config.e2eTestPassword2
					? [
							{
								name: 'Local E2E User 2',
								email: config.e2eTestEmail2,
								password: config.e2eTestPassword2
							}
						]
					: [])
			];

			const { internalAdapter } = await auth.$context;
			for (const user of e2eUsers) {
				if (!user.email || !user.password) continue;
				try {
					await auth.api.signUpEmail({
						body: {
							name: user.name,
							email: user.email,
							password: user.password
						}
					});
				} catch {
					// Ignore duplicate user error on hot reload or reused auth DB
				}
				const existing = await internalAdapter.findUserByEmail(user.email);
				if (existing && !existing.user.emailVerified) {
					await internalAdapter.updateUser(existing.user.id, { emailVerified: true });
				}
			}

			return auth as unknown as AuthInstance;
		} catch (error) {
			// Do not leak the PostgreSQL pool when migrations or seeding fail.
			if (closeSessionStore) {
				cachedSessionStoreClose = null;
				await closeSessionStore().catch(() => {});
			}
			throw error;
		}
	}

	const sessionStore = await createAuthSessionStore(config);
	cachedSessionStoreClose = sessionStore.close ?? null;

	const options: BetterAuthOptions = {
		...sharedOptions,
		...(sessionStore.database
			? { database: sessionStore.database }
			: { account: STATELESS_ACCOUNT_OPTIONS, databaseHooks: STATELESS_AUTH_DATABASE_HOOKS }),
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
		config.e2eTestEmail2 ?? '',
		config.e2eAuthStore ?? 'memory',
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
		config.authDatabaseConfigured,
		config.authDatabaseUrl
	].join('|');

	if (!cachedAuthPromise || cachedModeKey !== modeKey) {
		cachedModeKey = modeKey;
		cachedAuthPromise = createAuth(config);
	}

	return cachedAuthPromise;
}
