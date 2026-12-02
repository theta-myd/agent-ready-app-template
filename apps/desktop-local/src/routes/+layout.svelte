<script lang="ts">
import './layout.css';
import { ModeWatcher, userPrefersMode } from 'mode-watcher';
import { onMount } from 'svelte';
import favicon from '#lib/assets/favicon.svg';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authStore } from '#lib/state/auth.svelte.js';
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
