# apps/web — Agent & Contributor Guidelines

This file defines app-scoped UI/UX, SvelteKit, security, and verification rules for `apps/web/`. It is copied verbatim into downstream repositories by `bun run scaffold` so coding agents retain these conventions without needing the template repository's root docs.

---

## 1. UI, UX & Loading-State Conventions

### Async & Mutating Action Buttons (Required)

- **Show `<Spinner />` on every async or mutating action:** Every button that submits a form or triggers an async mutation (create, save/update, toggle, delete, tenant switch, sign-in, password/passkey actions) MUST show `shadcn-svelte`'s `<Spinner />` (`#lib/components/ui/spinner/index.js`) while pending and disable duplicate submissions.
- **Prevent button width jitter (`stableSubmitLabel`):** For labeled buttons whose text switches while pending (e.g., `Add task` -> `Adding…`, `Save` -> `Saving…`), overlay the idle and pending labels inside the same CSS grid cell (`inline-grid place-items-center` with `col-start-1 row-start-1` and `invisible` toggling — see `stableSubmitLabel` in `src/routes/(app)/todos/+page.svelte`) so buttons never resize when clicked.
- **Per-row pending tracking on lists:** Track row actions in a map (`pendingActions = $state<Record<string, 'toggle' | 'update' | 'delete'>>({})`) so only the active row's button spins while conflicting actions on that row stay disabled.
- **Reliable cleanup with `use:enhance`:** Use SvelteKit progressive enhancement (`use:enhance` with `SubmitFunction`) and clear pending flags inside `try { ... } finally { ... }` so failed or cancelled submissions never leave a button stuck spinning.
- **Destructive & icon-only buttons:** Style destructive row/icon actions with `text-destructive hover:text-destructive` and provide localized `aria-label` attributes on every icon-only button.

### Components, Accessibility, i18n & Theming

- **Use `shadcn-svelte` primitives and semantic HTML:** Prefer existing components under `src/lib/components/ui/` (`Button`, `Input`, `NativeSelect`, `Alert`, `Card`, `Badge`, `Spinner`, etc.) and semantic HTML elements (`<fieldset>`, `<form>`, `aria-pressed`, `aria-label` — Biome's `useSemanticElements` rule is enforced).
- **Follow bundled Svelte skills:** Consult the local skills under `.agents/skills/` (`shadcn-svelte`, `svelte-code-writer`, `svelte-core-bestpractices`; mirrored for Claude Code under `.claude/skills/`) before building non-trivial Svelte 5 runes or UI patterns.
- **Paraglide i18n (EN & JA):** Never hardcode user-visible strings in `.svelte` files. Add matching keys to both `messages/en.json` and `messages/ja.json` and render them via `m.<key>()` from `#lib/paraglide/messages.js`.
- **Light / Dark / System theming:** Use Tailwind semantic color tokens (`bg-background`, `text-muted-foreground`, `border-border`, `text-destructive`, etc.) so all views work cleanly under `mode-watcher`.

---

## 2. SvelteKit Routing & Server Boundaries

- **Prefer `load()` and form `actions`:** Use `+page.server.ts` / `+layout.server.ts` `load()` functions and form `actions` as the default for data loading and mutations. Do NOT add custom `+server.ts` API endpoints except for health checks (`/api/health`), auth handlers (`/api/auth/*`), webhooks, or asynchronous/background jobs.
- **Single backend boundary (`src/lib/server/backend.ts`):** Keep datastore and internal RPC implementations behind `src/lib/server/backend.ts` (and domain facades like `src/lib/server/todos-repo.ts`). Routes must not import provider-specific clients directly.
- **Server-side authorization:** Always derive the acting user and active tenant from server-side session state (`locals`) — never trust client-submitted user or tenant IDs.

---

## 3. Security Guardrails

- **Production auth/mock flags:** Keep `ENABLE_E2E_PASSWORD_AUTH="false"` and `ENABLE_MOCK_SCREENS="false"` in production (`ENABLE_MOCK_SCREENS=true` is rejected at startup unless `APP_STAGE` is `local`, `dev`, or `test`).
- **Hardened Better Auth defaults:** Keep implicit account linking disabled (`disableImplicitLinking: true`) and provider ID-token sign-in disabled (`disableIdTokenSignIn: true`).
- **No committed secrets:** Never commit `.env` (other than `.env.example`), private keys, or cloud credential files.

---

## 4. Verification Commands

Run these inside `apps/web/` before opening or updating a PR:

```bash
bun run lint        # Biome lint & format check (use `bun run format` to autofix)
bun run check       # Paraglide compile + client licenses + svelte-kit sync + svelte-check
bun run test:unit   # Vitest unit tests
bun run test:e2e    # Playwright E2E (override E2E_PORT if running parallel checkouts)
bun run test:mock   # Mock-screen E2E (override E2E_MOCK_PORT if running parallel checkouts)
```
