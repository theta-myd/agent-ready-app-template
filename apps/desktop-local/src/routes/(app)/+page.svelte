<script lang="ts">
import CpuIcon from '@lucide/svelte/icons/cpu';
import DatabaseIcon from '@lucide/svelte/icons/database';
import KeyRoundIcon from '@lucide/svelte/icons/key-round';
import ListTodoIcon from '@lucide/svelte/icons/list-todo';
import PawPrintIcon from '@lucide/svelte/icons/paw-print';
import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
import { onMount } from 'svelte';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { ipcClient } from '#lib/ipc/client.js';
import type { AppInfo } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';
import { authStore } from '#lib/state/auth.svelte.js';

let appInfo = $state<AppInfo | null>(null);

onMount(async () => {
	try {
		appInfo = await ipcClient.getAppInfo();
	} catch {
		appInfo = null;
	}
});
</script>

<svelte:head>
	<title>{m.overview_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex flex-col gap-6">
	<div class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">
			{m.overview_welcome({ name: authStore.user?.displayName ?? '' })}
		</h1>
		<p class="text-sm text-muted-foreground">{m.overview_subtitle()}</p>
	</div>

	<div class="grid gap-4 md:grid-cols-3">
		<Card.Root>
			<Card.Header class="pb-2">
				<div class="flex items-center justify-between">
					<Card.Title class="text-sm font-medium">{m.overview_card_runtime_title()}</Card.Title>
					<CpuIcon class="size-4 text-muted-foreground" aria-hidden="true" />
				</div>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2">
				{#if appInfo}
					<div class="flex items-center gap-2">
						<Badge variant="secondary">
							{m.overview_card_runtime_version({
								version: appInfo.version,
								mode: appInfo.buildMode
							})}
						</Badge>
					</div>
				{/if}
				<p class="text-xs text-muted-foreground">{m.overview_card_runtime_desc()}</p>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header class="pb-2">
				<div class="flex items-center justify-between">
					<Card.Title class="text-sm font-medium">{m.overview_card_db_title()}</Card.Title>
					<DatabaseIcon class="size-4 text-muted-foreground" aria-hidden="true" />
				</div>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2">
				{#if appInfo}
					<div>
						<Badge variant="outline">
							{m.overview_card_db_status({ status: appInfo.databaseStatus })}
						</Badge>
					</div>
				{/if}
				<p class="text-xs text-muted-foreground">{m.overview_card_db_desc()}</p>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header class="pb-2">
				<div class="flex items-center justify-between">
					<Card.Title class="text-sm font-medium">{m.overview_card_security_title()}</Card.Title>
					<ShieldCheckIcon class="size-4 text-muted-foreground" aria-hidden="true" />
				</div>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2">
				{#if appInfo}
					<div>
						<Badge variant={appInfo.singleInstanceEnabled ? 'default' : 'secondary'}>
							{appInfo.singleInstanceEnabled
								? m.overview_card_security_single_on()
								: m.overview_card_security_single_off()}
						</Badge>
					</div>
				{/if}
				<p class="text-xs text-muted-foreground">{m.overview_card_security_desc()}</p>
			</Card.Content>
		</Card.Root>
	</div>

	<div class="flex flex-wrap gap-3">
		<Button href="/todos">
			<ListTodoIcon class="me-2 size-4" aria-hidden="true" />
			{m.overview_cta_todos()}
		</Button>
		<Button href="/pets" variant="outline">
			<PawPrintIcon class="me-2 size-4" aria-hidden="true" />
			{m.overview_cta_pets()}
		</Button>
		<Button href="/account" variant="outline">
			<KeyRoundIcon class="me-2 size-4" aria-hidden="true" />
			{m.overview_cta_account()}
		</Button>
	</div>
</div>
