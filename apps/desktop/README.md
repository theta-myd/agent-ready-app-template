# apps/desktop

Tauri v2 desktop wrapper for [`apps/web`](../web/README.md) in the **Light** architecture.

## Overview

- **Local Development:** Loads `http://localhost:5173` (overridable via `APP_URL`).
- **Production / Cloud Run:** Set `APP_URL=https://<service>-<hash>.a.run.app` (at compile time or runtime) to wrap the deployed Cloud Run v2 service. If unset in a release build, the bundled [`public/index.html`](./public/index.html) setup page is displayed.
- **OS Browser OAuth + Deep Link:** Embedded WebViews face OAuth restrictions (such as Google `disallowed_useragent`) and cannot share OS-level Passkey / SSO sessions. The Rust shell intercepts navigations to Google (`accounts.google.com` / `oauth2.googleapis.com`), Amazon Cognito (`*.auth.<region>.amazoncognito.com` or optional `COGNITO_DOMAIN`), and Microsoft Entra ID (`login.microsoftonline.com`, `login.live.com`, `login.microsoft.com`, or optional `MICROSOFT_AUTHORITY`) via `on_navigation`, opens them in the OS default browser (`tauri-plugin-opener`), enforces single-instance focus (`tauri-plugin-single-instance`), and handles `agentreadyapp://` Deep Link callbacks (`tauri-plugin-deep-link`).

## Prerequisites

- [Rust](https://www.rust-lang.org/tools/install) with `clippy` and `rustfmt`
- [Bun](https://bun.sh/) (`bun install`)
- OS WebView runtime:
  - **Windows:** Microsoft Edge WebView2 Runtime (preinstalled on Windows 10/11) + MSVC Build Tools
  - **macOS:** Xcode Command Line Tools
  - **Linux:** `libwebkit2gtk-4.1-dev` and standard Tauri v2 system packages

## Local Development

1. Start the SvelteKit web app in `apps/web/`:

   ```bash
   cd apps/web
   bun install
   bun run --bun dev
   ```

2. In another terminal, install the Tauri CLI wrapper dependencies and launch the desktop window:

   ```bash
   cd apps/desktop
   bun install
   bun run dev
   ```

3. To point the desktop shell at a deployed Cloud Run URL instead of `http://localhost:5173`:

   ```bash
   APP_URL=https://<service>-<hash>.a.run.app bun run dev
   ```

## Deep Link & OAuth Flow

The shell registers the custom URI scheme `agentreadyapp://` in [`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json):

- **`agentreadyapp://auth/callback?...` / `agentreadyapp://auth/callback/<provider>?...`:** Rewrites onto `<app-origin>/api/auth/callback/<provider>?...` (`google` default, `cognito`, or `microsoft`) and navigates the main WebView window, focusing and unminimizing the desktop app.
- **`agentreadyapp://open/<path>?<query>`:** Navigates the main WebView window to `<app-origin>/<path>?<query>` (sanitized to stay strictly within `<app-origin>`).
- **WebView OAuth Interception:** Any attempt to navigate directly to Google OAuth (`accounts.google.com`, `oauth2.googleapis.com`), Amazon Cognito (`*.auth.<region>.amazoncognito.com` or `COGNITO_DOMAIN`), or Microsoft Entra ID (`login.microsoftonline.com`, `login.live.com`, `login.microsoft.com`, or `MICROSOFT_AUTHORITY`) inside the WebView is cancelled and handed off to the OS default browser via `tauri-plugin-opener`.
- **Linux / Windows Dev Registration:** In debug builds on Windows and on Linux, `register_all()` registers the `agentreadyapp://` scheme automatically for local testing. On Windows/macOS release installers (`bun run build`), the OS installer handles scheme registration.

## Verification & Build

Run formatting, lint, and unit tests from `apps/desktop/` (or directly with `cargo`):

```bash
cd apps/desktop
bun run check
```

Equivalent `cargo` commands inside `apps/desktop/src-tauri/`:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

To build a release installer pointing to Cloud Run:

```bash
APP_URL=https://<service>-<hash>.a.run.app bun run build
```
