/**
 * Whether the frontend is running inside the native Tauri WebView (`bun run dev` or a
 * packaged binary) rather than a plain browser (`bun run dev:web`, Vitest, Playwright).
 */
export function isTauriRuntime(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
