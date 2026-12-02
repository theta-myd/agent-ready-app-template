<script lang="ts">
import './layout.css';
import { ModeWatcher, userPrefersMode } from 'mode-watcher';
import { onMount } from 'svelte';
import favicon from '#lib/assets/favicon.svg';
import { MOCK_STATE_ATTRIBUTE, mockServedState } from '#lib/mock.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authStore } from '#lib/state/auth.svelte.js';
import { page } from '$app/state';
import type { LayoutProps } from './$types';

let { children }: LayoutProps = $props();

// Keep <meta name="color-scheme"> synchronized with mode-watcher so CSS `:root` and native
// WebView controls (scrollbars, form elements) follow Light/Dark/System overrides without
// runtime inline <script> injection.
$effect(() => {
	if (typeof document === 'undefined') return;
	const mode = userPrefersMode.current;
	const meta = document.querySelector('meta[name="color-scheme"]');
	if (meta) {
		meta.setAttribute('content', mode === 'dark' || mode === 'light' ? mode : 'light dark');
	}
});

$effect(() => {
	if (typeof document === 'undefined') return;
	document.documentElement.lang = getLocale();
});

// Mock screens (dev server only): name the fixture state served for the current URL on <html>, so
// E2E can check that `?state=` took effect. Compiled out of production builds.
if (__MOCK_SCREENS__) {
	$effect(() => {
		const state = mockServedState(page.url);
		if (state === undefined) {
			document.documentElement.removeAttribute(MOCK_STATE_ATTRIBUTE);
		} else {
			document.documentElement.setAttribute(MOCK_STATE_ATTRIBUTE, state);
		}
	});
}

onMount(() => {
	if (!authStore.initialized) {
		void authStore.refresh();
	}
});
</script>

<svelte:head>
	<link rel="icon" href={favicon} type="image/svg+xml">
</svelte:head>

<ModeWatcher disableHeadScriptInjection={true} />

{@render children()}
