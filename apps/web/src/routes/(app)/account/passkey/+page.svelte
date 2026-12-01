<script lang="ts">
import CheckCircle2Icon from '@lucide/svelte/icons/check-circle-2';
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import KeyRoundIcon from '@lucide/svelte/icons/key-round';
import PlusIcon from '@lucide/svelte/icons/plus';
import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
import Trash2Icon from '@lucide/svelte/icons/trash-2';
import * as Alert from '#lib/components/ui/alert/index.js';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { Spinner } from '#lib/components/ui/spinner/index.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { enhance, type SubmitFunction } from '$app/forms';
import type { PageProps } from './$types';

let { data, form }: PageProps = $props();

type CredentialItem = PageProps['data']['credentials'][number];

let confirmDialog = $state<HTMLDialogElement | null>(null);
let pendingDeleteTarget = $state<CredentialItem | null>(null);
let deletingId = $state<string | null>(null);

function formatCreatedAt(value: string): string {
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) {
		return value;
	}
	return new Intl.DateTimeFormat(getLocale(), {
		dateStyle: 'medium',
		timeStyle: 'short'
	}).format(parsed);
}

function formatAttachment(attachment: CredentialItem['authenticatorAttachment']): string | null {
	if (attachment === 'platform') return m.passkey_attachment_platform();
	if (attachment === 'cross-platform') return m.passkey_attachment_cross_platform();
	return null;
}

function openDeleteDialog(credential: CredentialItem) {
	if (deletingId) return;
	pendingDeleteTarget = credential;
	confirmDialog?.showModal();
}

function closeDeleteDialog() {
	if (deletingId) return;
	confirmDialog?.close('cancel');
}

function handleDialogClose() {
	if (confirmDialog) {
		confirmDialog.returnValue = '';
	}
	if (!deletingId) {
		pendingDeleteTarget = null;
	}
}

const handleDeleteSubmit: SubmitFunction = ({ cancel }) => {
	if (!pendingDeleteTarget || deletingId) {
		cancel();
		return;
	}
	deletingId = pendingDeleteTarget.credentialId;
	return async ({ update }) => {
		try {
			await update();
			confirmDialog?.close('deleted');
			pendingDeleteTarget = null;
		} finally {
			deletingId = null;
		}
	};
};

const showForceReauthButton = $derived(
	data.notice === 'sub_mismatch' || data.enrollResult === 'invalid_session'
);

const actionErrorMessage = $derived.by(() => {
	switch (form?.actionError) {
		case 'reauth_required':
			return m.passkey_notice_session_expired();
		case 'rate_limited':
			return m.passkey_err_rate_limited();
		case 'not_found':
			return m.passkey_err_not_found();
		case 'invalid_credential':
			return m.passkey_err_invalid_credential();
		case 'unavailable':
			return m.passkey_err_unavailable();
		default:
			return null;
	}
});
</script>

<svelte:head>
	<title>{m.passkey_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex flex-col gap-4">
	<Card.Root>
		<Card.Header>
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div>
					<Card.Title class="flex items-center gap-2">
						<KeyRoundIcon class="size-5" aria-hidden="true" />
						{m.passkey_title()}
					</Card.Title>
					<Card.Description>{m.passkey_description()}</Card.Description>
				</div>
				{#if data.authorized}
					<form method="POST" action="?/enroll">
						<Button type="submit">
							<PlusIcon data-icon="inline-start" aria-hidden="true" />
							{m.passkey_add_button()}
						</Button>
					</form>
				{/if}
			</div>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			{#if data.enrollResult === 'success'}
				<Alert.Root>
					<CheckCircle2Icon />
					<Alert.Title>{m.passkey_enroll_success_title()}</Alert.Title>
					<Alert.Description>{m.passkey_enroll_success_desc()}</Alert.Description>
				</Alert.Root>
			{:else if data.enrollResult === 'invalid_session'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_enroll_invalid_session_title()}</Alert.Title>
					<Alert.Description>{m.passkey_enroll_invalid_session_desc()}</Alert.Description>
				</Alert.Root>
			{:else if data.enrollResult === 'application_error' || data.enrollResult === 'failed'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_enroll_failed_title()}</Alert.Title>
					<Alert.Description>{m.passkey_enroll_failed_desc()}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if data.notice === 'sub_mismatch'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_notice_sub_mismatch_title()}</Alert.Title>
					<Alert.Description>{m.passkey_notice_sub_mismatch_desc()}</Alert.Description>
				</Alert.Root>
			{:else if data.notice === 'session_expired'}
				<Alert.Root>
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_notice_session_expired_title()}</Alert.Title>
					<Alert.Description>{m.passkey_notice_session_expired()}</Alert.Description>
				</Alert.Root>
			{:else if data.notice === 'rate_limited'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_err_title()}</Alert.Title>
					<Alert.Description>{m.passkey_err_rate_limited()}</Alert.Description>
				</Alert.Root>
			{:else if data.notice === 'auth_failed'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_err_title()}</Alert.Title>
					<Alert.Description>{m.passkey_notice_auth_failed()}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if form?.actionSuccess === 'deleted'}
				<Alert.Root>
					<CheckCircle2Icon />
					<Alert.Title>{m.passkey_delete_success_title()}</Alert.Title>
					<Alert.Description>{m.passkey_delete_success_desc()}</Alert.Description>
				</Alert.Root>
			{:else if form?.actionSuccess === 'already_deleted'}
				<Alert.Root>
					<CheckCircle2Icon />
					<Alert.Title>{m.passkey_delete_already_gone_title()}</Alert.Title>
					<Alert.Description>{m.passkey_delete_already_gone_desc()}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if actionErrorMessage}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_err_title()}</Alert.Title>
					<Alert.Description>{actionErrorMessage}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if data.loadError === 'rate_limited'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_err_title()}</Alert.Title>
					<Alert.Description>{m.passkey_err_rate_limited()}</Alert.Description>
				</Alert.Root>
			{:else if data.loadError === 'unavailable'}
				<Alert.Root variant="destructive">
					<CircleAlertIcon />
					<Alert.Title>{m.passkey_err_title()}</Alert.Title>
					<Alert.Description>{m.passkey_err_unavailable()}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if !data.authorized}
				<div class="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4">
					<p class="text-sm text-foreground">{m.passkey_verify_prompt()}</p>
					<p class="text-xs text-muted-foreground">{m.passkey_desktop_browser_note()}</p>
					<div class="flex flex-wrap items-center gap-2 pt-1">
						{#if showForceReauthButton}
							<form method="POST" action="?/reauthorize">
								<Button type="submit">
									<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
									{m.passkey_reauth_button()}
								</Button>
							</form>
						{:else}
							<form method="POST" action="?/authorize">
								<Button type="submit">
									<ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
									{m.passkey_verify_button()}
								</Button>
							</form>
						{/if}
					</div>
				</div>
			{:else if showForceReauthButton}
				<div class="flex flex-wrap items-center gap-2">
					<form method="POST" action="?/reauthorize">
						<Button type="submit" variant="outline">
							<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
							{m.passkey_reauth_button()}
						</Button>
					</form>
				</div>
			{/if}
		</Card.Content>
	</Card.Root>

	{#if data.authorized}
		<Card.Root>
			<Card.Header>
				<div class="flex flex-wrap items-center justify-between gap-2">
					<Card.Title class="text-base">
						{m.passkey_list_heading({ count: String(data.credentials.length) })}
					</Card.Title>
					<p class="text-xs text-muted-foreground">{m.passkey_desktop_browser_note()}</p>
				</div>
			</Card.Header>
			<Card.Content>
				{#if data.credentials.length === 0}
					<p class="py-6 text-center text-sm text-muted-foreground">{m.passkey_empty()}</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.credentials as credential (credential.credentialId)}
							{@const attachmentLabel = formatAttachment(credential.authenticatorAttachment)}
							<li
								class="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
							>
								<div class="min-w-0 flex-1 space-y-1">
									<div class="flex flex-wrap items-center gap-2">
										<p class="truncate text-sm font-medium">
											{credential.friendlyCredentialName || m.passkey_unnamed()}
										</p>
										{#if attachmentLabel}
											<Badge variant="secondary">{attachmentLabel}</Badge>
										{/if}
										{#each credential.authenticatorTransports as transport (transport)}
											<Badge variant="outline" class="font-mono text-xs">{transport}</Badge>
										{/each}
									</div>
									{#if credential.createdAt}
										<p class="text-xs text-muted-foreground">
											{m.passkey_created_at({ timestamp: formatCreatedAt(credential.createdAt) })}
										</p>
									{/if}
								</div>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={deletingId !== null}
									class="text-destructive hover:text-destructive"
									onclick={() => openDeleteDialog(credential)}
								>
									<Trash2Icon data-icon="inline-start" aria-hidden="true" />
									{m.passkey_delete_button()}
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>

<dialog
	bind:this={confirmDialog}
	class="passkey-confirm-dialog m-auto w-full max-w-md rounded-xl border border-border bg-background p-6 text-foreground shadow-lg"
	aria-labelledby="delete-passkey-dialog-title"
	aria-describedby="delete-passkey-dialog-desc"
	onclose={handleDialogClose}
>
	<div class="flex flex-col gap-4">
		<div class="space-y-1.5">
			<h1 id="delete-passkey-dialog-title" class="text-lg font-semibold">
				{m.passkey_delete_confirm_title()}
			</h1>
			<p id="delete-passkey-dialog-desc" class="text-sm text-muted-foreground">
				{m.passkey_delete_confirm_desc({
					name: pendingDeleteTarget?.friendlyCredentialName || m.passkey_unnamed()
				})}
			</p>
			<p class="text-xs text-muted-foreground">{m.passkey_delete_fallback_note()}</p>
		</div>
		<div class="flex flex-wrap justify-end gap-2">
			<Button
				type="button"
				variant="outline"
				autofocus
				disabled={deletingId !== null}
				onclick={closeDeleteDialog}
			>
				{m.common_cancel()}
			</Button>
			<form method="POST" action="?/delete" use:enhance={handleDeleteSubmit}>
				<input type="hidden" name="credentialId" value={pendingDeleteTarget?.credentialId ?? ''}>
				<Button type="submit" variant="destructive" disabled={deletingId !== null}>
					{#if deletingId !== null}
						<Spinner data-icon="inline-start" />
						{m.passkey_deleting()}
					{:else}
						<Trash2Icon data-icon="inline-start" aria-hidden="true" />
						{m.passkey_delete_confirm_submit()}
					{/if}
				</Button>
			</form>
		</div>
	</div>
</dialog>

<style>
.passkey-confirm-dialog:modal {
	overscroll-behavior: contain;
}

.passkey-confirm-dialog::backdrop {
	background: rgb(0 0 0 / 0.5);
	overflow: hidden;
	overscroll-behavior: contain;
}
</style>
