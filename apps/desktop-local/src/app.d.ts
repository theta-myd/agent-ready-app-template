// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {}

	/**
	 * Mock screens are on: `true` only in the Vite dev server started with `ENABLE_MOCK_SCREENS=true`.
	 * `vite build` compiles it to `false` (see `vite.config.ts`), which removes the code behind it.
	 */
	const __MOCK_SCREENS__: boolean;
}

export {};
