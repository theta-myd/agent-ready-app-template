<script lang="ts">
import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
import { authClient } from '#lib/auth-client.js';
import LanguageToggle from '#lib/components/language-toggle.svelte';
import ThemeToggle from '#lib/components/theme-toggle.svelte';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import { goto } from '$app/navigation';
import type { PageProps } from './$types';

let { data }: PageProps = $props();

async function handleSignOut() {
	await authClient.signOut();
	await goto('/login');
}
</script>

<svelte:head>
	<title>{m.unauthorized_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex min-h-svh items-center justify-center bg-muted p-6">
	<Card.Root class="w-full max-w-md">
		<Card.Header class="text-center">
			<div class="relative flex items-center justify-center">
				<div
					class="mx-auto flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive"
				>
					<ShieldAlertIcon class="size-5" aria-hidden="true" />
				</div>
				<div class="absolute end-0 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
					<LanguageToggle />
					<ThemeToggle />
				</div>
			</div>
			<Card.Title class="text-xl">{m.unauthorized_title()}</Card.Title>
			<Card.Description>
				{#if data.email}
					{m.unauthorized_desc_with_email_before()}<strong
						>{data.email}</strong
					>{m.unauthorized_desc_with_email_after()}
				{:else}
					{m.unauthorized_desc_generic()}
				{/if}
			</Card.Description>
		</Card.Header>
		<Card.Footer class="justify-center">
			<Button variant="outline" onclick={handleSignOut}>{m.unauthorized_sign_out()}</Button>
		</Card.Footer>
	</Card.Root>
</div>
