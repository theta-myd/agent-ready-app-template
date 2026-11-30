/**
 * Stateless deep-link handoff bridge for the Tauri desktop shell (`apps/desktop/`).
 *
 * When the desktop WebView initiates social OAuth sign-in, Better Auth binds the OAuth `state`
 * cookie (and PKCE verifier) to the WebView. Tauri intercepts navigation to the identity provider,
 * prefixes the `state` query parameter with `DESKTOP_OAUTH_STATE_PREFIX`, and opens the URL in the
 * OS default browser. When the IdP redirects the OS browser back to `/api/auth/callback/<provider>`,
 * this module detects the prefix, strips it, and renders a script-free HTML handoff page targeting
 * `<scheme>://auth/callback/<provider>?...`. Tauri receives the deep link and navigates the WebView
 * to `/api/auth/callback/<provider>?...` (with the unwrapped `state`), where Better Auth verifies
 * the WebView's own state cookie, exchanges the code, and sets the session cookie on the WebView.
 */

export const DESKTOP_OAUTH_STATE_PREFIX = 'arat-desktop.';
export const DEFAULT_DEV_DESKTOP_DEEP_LINK_SCHEME = 'agentreadyapp';

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]{1,62}$/;
const SAFE_STATE_PATTERN = /^[\x21-\x7e]{1,512}$/;
const CALLBACK_PATH_PREFIX = '/api/auth/callback/';

const DISALLOWED_SCHEMES = new Set([
	'http',
	'https',
	'javascript',
	'data',
	'vbscript',
	'file',
	'blob',
	'about',
	'ws',
	'wss',
	'ftp',
	'mailto',
	'tel',
	'sms'
]);

const SUPPORTED_DESKTOP_PROVIDERS = new Set(['google', 'cognito', 'microsoft']);

const FORWARDED_CALLBACK_PARAMS = ['code', 'error', 'error_description'] as const;

export const DESKTOP_BRIDGE_CSP =
	"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Validates `DESKTOP_DEEP_LINK_SCHEME`.
 *
 * - In development (`isProduction === false`), an unset value defaults to `agentreadyapp` so local
 *   desktop testing works out of the box with `apps/desktop`'s debug defaults.
 * - In production (`isProduction === true`), an unset value disables the bridge (`null`) so
 *   web-only deployments expose no custom-scheme handoff surface and never target the template's
 *   placeholder scheme by accident.
 */
export function parseDesktopDeepLinkScheme(
	raw: string | undefined,
	isProduction: boolean
): string | null {
	const trimmed = raw?.trim().toLowerCase() ?? '';
	if (trimmed.length === 0) {
		return isProduction ? null : DEFAULT_DEV_DESKTOP_DEEP_LINK_SCHEME;
	}

	if (trimmed.includes('change_me') || trimmed.startsWith('your-')) {
		return null;
	}

	if (DISALLOWED_SCHEMES.has(trimmed) || !SCHEME_PATTERN.test(trimmed)) {
		return null;
	}

	return trimmed;
}

/**
 * Extracts the OAuth provider segment from `/api/auth/callback/<provider>`, or returns `null` for
 * any other path.
 */
export function extractAuthCallbackProvider(pathname: string): string | null {
	if (!pathname.startsWith(CALLBACK_PATH_PREFIX)) {
		return null;
	}
	const provider = pathname.slice(CALLBACK_PATH_PREFIX.length);
	if (!provider || provider.includes('/') || provider.includes('%')) {
		return null;
	}
	return provider;
}

/**
 * Builds `<scheme>://auth/callback/<provider>?...` when the incoming OAuth callback carries a
 * single `state` parameter tagged with `DESKTOP_OAUTH_STATE_PREFIX`, or returns `null` for regular
 * web browser callbacks (or malformed/unsupported inputs).
 */
export function buildDesktopCallbackDeepLink(
	requestUrl: URL,
	provider: string,
	scheme: string
): string | null {
	if (!SUPPORTED_DESKTOP_PROVIDERS.has(provider)) {
		return null;
	}

	const normalizedScheme = parseDesktopDeepLinkScheme(scheme, true);
	if (!normalizedScheme) {
		return null;
	}

	const states = requestUrl.searchParams.getAll('state');
	if (states.length !== 1) {
		return null;
	}

	const rawState = states[0];
	if (!rawState.startsWith(DESKTOP_OAUTH_STATE_PREFIX)) {
		return null;
	}

	const unwrappedState = rawState.slice(DESKTOP_OAUTH_STATE_PREFIX.length);
	if (!SAFE_STATE_PATTERN.test(unwrappedState)) {
		return null;
	}

	const params = new URLSearchParams();
	params.set('state', unwrappedState);

	for (const key of FORWARDED_CALLBACK_PARAMS) {
		const values = requestUrl.searchParams.getAll(key);
		if (values.length === 1 && values[0].length > 0) {
			params.set(key, values[0]);
		}
	}

	return `${normalizedScheme}://auth/callback/${provider}?${params.toString()}`;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

/**
 * Renders a minimal, script-free HTML handoff page that hands the OAuth callback back to the
 * desktop shell via `<meta http-equiv="refresh">` and an explicit fallback button.
 */
export function renderDesktopCallbackBridgeResponse(deepLinkUrl: string): Response {
	const escapedUrl = escapeHtml(deepLinkUrl);
	const html = `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<meta name="referrer" content="no-referrer" />
	<meta http-equiv="refresh" content="0;url=${escapedUrl}" />
	<title>Returning to Desktop App</title>
	<style>
		:root { color-scheme: light dark; }
		body {
			margin: 0;
			min-height: 100vh;
			display: grid;
			place-items: center;
			padding: 1.5rem;
			font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
			background: Canvas;
			color: CanvasText;
		}
		main {
			max-width: 26rem;
			width: 100%;
			padding: 2rem;
			border-radius: 0.75rem;
			border: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
			text-align: center;
		}
		h1 { margin: 0 0 0.75rem; font-size: 1.25rem; }
		p { margin: 0 0 1.25rem; line-height: 1.5; opacity: 0.85; font-size: 0.95rem; }
		.btn {
			display: inline-block;
			padding: 0.65rem 1.25rem;
			border-radius: 0.5rem;
			background: CanvasText;
			color: Canvas;
			text-decoration: none;
			font-weight: 600;
		}
		.secondary {
			display: block;
			margin-top: 1rem;
			font-size: 0.85rem;
			color: inherit;
			opacity: 0.75;
		}
	</style>
</head>
<body>
	<main>
		<h1>Returning to Desktop App</h1>
		<p>Allow your browser to open the desktop app to finish signing in. You can close this tab once the app opens.</p>
		<a class="btn" href="${escapedUrl}">Open Desktop App</a>
		<a class="secondary" href="/login">Return to web sign-in</a>
	</main>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			pragma: 'no-cache',
			'referrer-policy': 'no-referrer'
		}
	});
}
