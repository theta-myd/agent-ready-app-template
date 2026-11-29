<script lang="ts">
import { Badge } from '#lib/components/ui/badge/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import type { PageProps } from './$types';

let { data }: PageProps = $props();

const isStandard = $derived(data.architectureVariant === 'standard');
const isDsql = $derived(!isStandard && data.firestore.provider === 'dsql');

const sessionStorageLabel = $derived.by(() => {
	if (data.authMode === 'postgres-db') return 'PostgreSQL DB Session (auth schema)';
	if (data.authMode === 'e2e-memory-sqlite') return 'In-Memory SQLite (E2E)';
	return 'Encrypted JWE Cookie';
});
</script>

<svelte:head>
	<title>Overview — Agent Ready App</title>
</svelte:head>

<div class="grid gap-4 md:grid-cols-3">
	<Card.Root id="auth">
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<Card.Title>Session &amp; Auth</Card.Title>
				<Badge variant="secondary">{data.authMode}</Badge>
			</div>
			<Card.Description>Signed in as {data.user.email}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
			<div class="flex items-center justify-between">
				<span>Access policy</span>
				<Badge variant="outline">{data.accessMode}</Badge>
			</div>
			<div class="flex items-center justify-between">
				<span>Session storage</span>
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
						{data.standardStatus.apiConfigured ? 'configured' : 'unconfigured'}
					</Badge>
				</div>
				<Card.Description>Tenant-scoped Rust API with PostgreSQL RLS</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between">
					<span>Auth DB</span>
					<Badge variant={data.standardStatus.authDbConfigured ? 'secondary' : 'outline'}>
						{data.standardStatus.authDbConfigured ? 'configured' : 'unconfigured'}
					</Badge>
				</div>
				<div class="flex items-center justify-between">
					<span>Active tenant</span>
					<span class="font-mono text-xs">
						{data.activeTenant
							? `${data.activeTenant.name} (@${data.activeTenant.slug})`
							: 'not-resolved'}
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
				<Card.Description>Serverless distributed PostgreSQL (IAM auth)</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between gap-2">
					<span>Cluster</span>
					<span class="truncate font-mono text-xs">{data.firestore.projectId}</span>
				</div>
				<div class="flex items-center justify-between gap-2">
					<span>Target</span>
					<span class="font-mono text-xs">
						{data.firestore.emulatorHost ?? 'AWS Aurora DSQL (IAM)'}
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
				<Card.Description>Server-side datastore (Standard Native)</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
				<div class="flex items-center justify-between">
					<span>Project</span>
					<span class="font-mono text-xs">{data.firestore.projectId}</span>
				</div>
				<div class="flex items-center justify-between">
					<span>Target</span>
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
				<Card.Title>{isStandard ? 'Standard Architecture' : 'Light Architecture'}</Card.Title>
				<Badge variant="secondary">{isStandard ? 'BFF + API' : 'scale-to-zero'}</Badge>
			</div>
			<Card.Description>
				{isStandard
					? 'SvelteKit BFF + Rust Connect RPC API'
					: isDsql
						? 'Scale-to-zero AWS Lambda Web Functions template'
						: 'Scale-to-zero Cloud Run v2 template'}
			</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-2 text-sm text-muted-foreground">
			<div class="flex items-center justify-between">
				<span>Runtime</span>
				<span>{isDsql ? 'SvelteKit 3 + adapter-node' : 'SvelteKit 3 + adapter-bun'}</span>
			</div>
			<div class="flex items-center justify-between">
				<span>{isDsql ? 'Compute' : 'Container'}</span>
				<span>{isDsql ? 'Lambda Web Functions (ARM64)' : 'oven/bun:distroless (nonroot)'}</span>
			</div>
		</Card.Content>
	</Card.Root>
</div>

<Card.Root id="architecture" class="flex-1">
	<Card.Header>
		<Card.Title>Starter Workspace</Card.Title>
		<Card.Description>
			Sidebar navigation combines shadcn-svelte <code>sidebar-07</code>, <code>dashboard-01</code>,
			and <code>sidebar-03</code>; authentication uses <code>login-03</code> with Better Auth.
		</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-3 text-sm text-muted-foreground">
		{#if isStandard}
			<p>
				Running in <strong>Standard</strong> architecture mode: Better Auth persists revocable
				sessions in PostgreSQL (<code>auth</code> schema), while SvelteKit server loaders and form
				actions call the Rust Connect RPC API with short-lived HS256 internal user JWTs.
			</p>
		{:else if isDsql}
			<p>
				Replace this panel with your domain views and Aurora DSQL server loaders. In production on
				AWS Lambda Web Functions, keep <code>ENABLE_E2E_PASSWORD_AUTH=false</code> so Better Auth
				runs in zero-DB Stateless Cookie mode with Amazon Cognito Managed Login (and optional Google
				OAuth).
			</p>
		{:else}
			<p>
				Replace this panel with your domain views and Firestore server loaders. In production on
				Cloud Run, set <code>ENABLE_E2E_PASSWORD_AUTH=false</code> so Better Auth runs in zero-DB
				Stateless Cookie mode with Google OAuth.
			</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<Badge variant="outline">Svelte 5 Runes</Badge>
			<Badge variant="outline">SvelteKit 3</Badge>
			<Badge variant="outline">Tailwind v4</Badge>
			{#if isStandard}
				<Badge variant="outline">Connect RPC</Badge>
				<Badge variant="outline">PostgreSQL RLS</Badge>
			{:else if isDsql}
				<Badge variant="outline">Aurora DSQL Ready</Badge>
			{:else}
				<Badge variant="outline">Firestore Emulator Ready</Badge>
			{/if}
			<Badge variant="outline">Tauri Ready</Badge>
		</div>
	</Card.Content>
</Card.Root>
