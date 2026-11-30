<script lang="ts">
import { Badge } from '#lib/components/ui/badge/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import type { PageProps } from './$types';

let { data }: PageProps = $props();

const isStandard = $derived(data.architectureVariant === 'standard');
const isDsql = $derived(!isStandard && data.firestore.provider === 'dsql');
const isCosmos = $derived(!isStandard && data.firestore.provider === 'cosmos');

const sessionStorageLabel = $derived.by(() => {
	if (data.authMode === 'postgres-db') return m.overview_session_postgres();
	if (data.authMode === 'e2e-memory-sqlite') return m.overview_session_e2e_sqlite();
	return m.overview_session_jwe();
});
</script>

<svelte:head>
	<title>{m.overview_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="grid gap-4 md:grid-cols-3">
	<Card.Root id="auth">
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<Card.Title>{m.overview_session_title()}</Card.Title>
				<Badge variant="secondary">{data.authMode}</Badge>
			</div>
			<Card.Description>{m.overview_signed_in_as({ email: data.user.email })}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
			<div class="flex items-center justify-between">
				<span>{m.overview_access_policy()}</span>
				<Badge variant="outline">{data.accessMode}</Badge>
			</div>
			<div class="flex items-center justify-between">
				<span>{m.overview_session_storage()}</span>
				<span>{sessionStorageLabel}</span>
			</div>
		</Card.Content>
	</Card.Root>

	{#if isStandard}
		<Card.Root id="datastore">
			<Card.Header>
				<div class="flex items-center justify-between gap-2">
					<Card.Title>Connect RPC + PostgreSQL</Card.Title>
					<Badge variant={data.standardStatus.apiConfigured ? 'secondary' : 'outline'}>
						{data.standardStatus.apiConfigured ? m.common_configured() : m.common_unconfigured()}
					</Badge>
				</div>
				<Card.Description>{m.overview_standard_datastore_desc()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between">
					<span>{m.overview_auth_db()}</span>
					<Badge variant={data.standardStatus.authDbConfigured ? 'secondary' : 'outline'}>
						{data.standardStatus.authDbConfigured ? m.common_configured() : m.common_unconfigured()}
					</Badge>
				</div>
				<div class="flex items-center justify-between">
					<span>{m.overview_active_tenant()}</span>
					<span class="font-mono text-xs">
						{data.activeTenant
							? `${data.activeTenant.name} (@${data.activeTenant.slug})`
							: m.common_not_resolved()}
					</span>
				</div>
			</Card.Content>
		</Card.Root>
	{:else if isDsql}
		<Card.Root id="datastore">
			<Card.Header>
				<div class="flex items-center justify-between gap-2">
					<Card.Title>Amazon Aurora DSQL</Card.Title>
					<Badge variant={data.firestore.mode === 'unconfigured' ? 'outline' : 'secondary'}>
						{data.firestore.mode}
					</Badge>
				</div>
				<Card.Description>{m.overview_dsql_desc()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between gap-2">
					<span>{m.overview_cluster()}</span>
					<span class="truncate font-mono text-xs">{data.firestore.projectId}</span>
				</div>
				<div class="flex items-center justify-between gap-2">
					<span>{m.overview_target()}</span>
					<span class="font-mono text-xs">
						{data.firestore.emulatorHost ?? 'AWS Aurora DSQL (IAM)'}
					</span>
				</div>
			</Card.Content>
		</Card.Root>
	{:else if isCosmos}
		<Card.Root id="datastore">
			<Card.Header>
				<div class="flex items-center justify-between gap-2">
					<Card.Title>Azure Cosmos DB</Card.Title>
					<Badge variant={data.firestore.mode === 'unconfigured' ? 'outline' : 'secondary'}>
						{data.firestore.mode}
					</Badge>
				</div>
				<Card.Description>{m.overview_cosmos_desc()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between gap-2">
					<span>{m.overview_account()}</span>
					<span class="truncate font-mono text-xs">{data.firestore.projectId}</span>
				</div>
				<div class="flex items-center justify-between gap-2">
					<span>{m.overview_target()}</span>
					<span class="font-mono text-xs">
						{data.firestore.emulatorHost ?? 'Azure Cosmos DB (Entra ID RBAC)'}
					</span>
				</div>
			</Card.Content>
		</Card.Root>
	{:else}
		<Card.Root id="datastore">
			<Card.Header>
				<div class="flex items-center justify-between gap-2">
					<Card.Title>Cloud Firestore</Card.Title>
					<Badge variant={data.firestore.mode === 'unconfigured' ? 'outline' : 'secondary'}>
						{data.firestore.mode}
					</Badge>
				</div>
				<Card.Description>{m.overview_firestore_desc()}</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between">
					<span>{m.overview_project()}</span>
					<span class="font-mono text-xs">{data.firestore.projectId}</span>
				</div>
				<div class="flex items-center justify-between">
					<span>{m.overview_target()}</span>
					<span class="font-mono text-xs">
						{data.firestore.emulatorHost ?? 'GCP Native (ADC)'}
					</span>
				</div>
			</Card.Content>
		</Card.Root>
	{/if}

	<Card.Root id="compute">
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<Card.Title>
					{isStandard ? m.overview_arch_standard_title() : m.overview_arch_light_title()}
				</Card.Title>
				<Badge variant="secondary">{isStandard ? 'BFF + API' : 'scale-to-zero'}</Badge>
			</div>
			<Card.Description>
				{isStandard
					? m.overview_arch_standard_desc()
					: isDsql
						? m.overview_arch_aws_light_desc()
						: isCosmos
							? m.overview_arch_azure_light_desc()
							: m.overview_arch_gcp_light_desc()}
			</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
			<div class="flex items-center justify-between">
				<span>{m.overview_runtime()}</span>
				<span>{isDsql ? 'SvelteKit 3 + adapter-node' : 'SvelteKit 3 + adapter-bun'}</span>
			</div>
			<div class="flex items-center justify-between">
				<span>{isDsql ? m.overview_compute() : m.overview_container()}</span>
				<span>{isDsql ? 'Lambda Web Functions (ARM64)' : 'oven/bun:distroless (nonroot)'}</span>
			</div>
		</Card.Content>
	</Card.Root>
</div>

<Card.Root id="architecture" class="flex-1">
	<Card.Header>
		<Card.Title>{m.overview_starter_title()}</Card.Title>
		<Card.Description>{m.overview_starter_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-3 text-sm text-muted-foreground">
		{#if isStandard}
			<p>{m.overview_starter_body_standard()}</p>
		{:else if isDsql}
			<p>{m.overview_starter_body_dsql()}</p>
		{:else if isCosmos}
			<p>{m.overview_starter_body_cosmos()}</p>
		{:else}
			<p>{m.overview_starter_body_firestore()}</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<Badge variant="outline">Svelte 5 Runes</Badge>
			<Badge variant="outline">SvelteKit 3</Badge>
			<Badge variant="outline">Tailwind v4</Badge>
			<Badge variant="outline">Paraglide JS (i18n)</Badge>
			{#if isStandard}
				<Badge variant="outline">Connect RPC</Badge>
				<Badge variant="outline">PostgreSQL RLS</Badge>
			{:else if isDsql}
				<Badge variant="outline">Aurora DSQL Ready</Badge>
			{:else if isCosmos}
				<Badge variant="outline">Cosmos DB Emulator Ready</Badge>
			{:else}
				<Badge variant="outline">Firestore Emulator Ready</Badge>
			{/if}
			<Badge variant="outline">Tauri Ready</Badge>
		</div>
	</Card.Content>
</Card.Root>
