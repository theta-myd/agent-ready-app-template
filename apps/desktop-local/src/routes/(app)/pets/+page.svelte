<script lang="ts">
import CheckIcon from '@lucide/svelte/icons/check';
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import PencilIcon from '@lucide/svelte/icons/pencil';
import PlusIcon from '@lucide/svelte/icons/plus';
import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
import Trash2Icon from '@lucide/svelte/icons/trash-2';
import XIcon from '@lucide/svelte/icons/x';
import { onMount } from 'svelte';
import * as Alert from '#lib/components/ui/alert/index.js';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { Input } from '#lib/components/ui/input/index.js';
import * as NativeSelect from '#lib/components/ui/native-select/index.js';
import { Spinner } from '#lib/components/ui/spinner/index.js';
import { ipcClient } from '#lib/ipc/client.js';
import { extractErrorMessage, type PetItem, type PetStatus } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';

const PET_STATUSES: readonly PetStatus[] = ['available', 'pending', 'sold'];

let selectedStatus = $state<PetStatus>('available');
let pets = $state<PetItem[]>([]);
let totalReceived = $state(0);
let truncated = $state(false);
let apiBaseUrl = $state<string | null>(null);
let loading = $state(true);
let loadSeq = 0;

let newName = $state('');
let newStatus = $state<PetStatus>('available');
let creating = $state(false);

let editingId = $state<string | null>(null);
let editingName = $state('');
let editingStatus = $state<PetStatus>('available');
let pendingActions = $state<Record<string, 'update' | 'delete'>>({});

let errorMessage = $state<string | null>(null);
// A failed list load stays visible until a load succeeds; other actions only clear `errorMessage`.
let loadError = $state<string | null>(null);
let statusMessage = $state<string | null>(null);

const isSavingEdit = $derived(editingId !== null && pendingActions[editingId] === 'update');
const shownError = $derived(errorMessage ?? loadError);

function statusLabel(status: PetStatus): string {
	switch (status) {
		case 'available':
			return m.pets_status_available();
		case 'pending':
			return m.pets_status_pending();
		case 'sold':
			return m.pets_status_sold();
	}
}

function statusBadgeVariant(status: PetStatus): 'default' | 'secondary' | 'outline' {
	switch (status) {
		case 'available':
			return 'default';
		case 'pending':
			return 'secondary';
		case 'sold':
			return 'outline';
	}
}

async function loadPets(status: PetStatus) {
	const seq = ++loadSeq;
	loading = true;
	errorMessage = null;
	loadError = null;
	try {
		const res = await ipcClient.listPets(status);
		if (seq !== loadSeq) return;
		pets = res.items;
		totalReceived = res.totalReceived;
		truncated = res.truncated;
		apiBaseUrl = res.apiBaseUrl;
	} catch (err) {
		if (seq !== loadSeq) return;
		// The list for this status is unknown: do not keep showing rows loaded for another status.
		pets = [];
		totalReceived = 0;
		truncated = false;
		cancelEditing();
		loadError = extractErrorMessage(err, m.error_generic());
	} finally {
		if (seq === loadSeq) {
			loading = false;
		}
	}
}

onMount(() => {
	void loadPets(selectedStatus);
});

function handleSelectStatus(status: PetStatus) {
	if (status === selectedStatus && !shownError) return;
	selectedStatus = status;
	newStatus = status;
	cancelEditing();
	statusMessage = null;
	void loadPets(status);
}

async function handleCreate(event: SubmitEvent) {
	event.preventDefault();
	if (creating) return;
	const trimmed = newName.trim();
	if (!trimmed) return;
	creating = true;
	errorMessage = null;
	statusMessage = null;
	try {
		const created = await ipcClient.createPet(trimmed, newStatus);
		// While the list could not be loaded, do not show the new pet as if it were the whole list.
		if (created.status === selectedStatus && !loadError) {
			pets = [created, ...pets.filter((item) => item.id !== created.id)];
			totalReceived += 1;
		}
		newName = '';
		statusMessage = m.pets_created_notice({
			name: created.name,
			id: created.id,
			status: statusLabel(created.status)
		});
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		creating = false;
	}
}

function startEditing(pet: PetItem) {
	if (isSavingEdit || pendingActions[pet.id]) return;
	editingId = pet.id;
	editingName = pet.name;
	editingStatus = pet.status;
	errorMessage = null;
}

function cancelEditing() {
	editingId = null;
	editingName = '';
	editingStatus = selectedStatus;
}

async function handleUpdate(event: SubmitEvent, petId: string) {
	event.preventDefault();
	if (pendingActions[petId]) return;
	pendingActions[petId] = 'update';
	errorMessage = null;
	statusMessage = null;
	try {
		const updated = await ipcClient.updatePet(petId, editingName, editingStatus);
		if (updated.status === selectedStatus) {
			pets = pets.map((item) => (item.id === updated.id ? updated : item));
		} else {
			pets = pets.filter((item) => item.id !== updated.id);
			totalReceived = Math.max(0, totalReceived - 1);
		}
		cancelEditing();
		statusMessage = m.pets_updated_notice({
			name: updated.name,
			id: updated.id,
			status: statusLabel(updated.status)
		});
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingActions[petId];
	}
}

async function handleDelete(pet: PetItem) {
	if (pendingActions[pet.id]) return;
	pendingActions[pet.id] = 'delete';
	errorMessage = null;
	statusMessage = null;
	try {
		await ipcClient.deletePet(pet.id);
		pets = pets.filter((item) => item.id !== pet.id);
		totalReceived = Math.max(0, totalReceived - 1);
		if (editingId === pet.id) cancelEditing();
		statusMessage = m.pets_deleted_notice({ name: pet.name, id: pet.id });
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingActions[pet.id];
	}
}
</script>

<svelte:head>
	<title>{m.pets_page_title({ appName: m.app_name() })}</title>
</svelte:head>

{#snippet stableSubmitLabel(
	pending: boolean,
	idleText: string,
	pendingText: string,
	gapClass: string,
	iconSizeClass: string,
	IdleIcon: typeof PlusIcon
)}
	<span class="inline-grid place-items-center">
		<span
			class={[
				'col-start-1 row-start-1 inline-flex items-center justify-center',
				gapClass,
				pending && 'invisible'
			]}
			aria-hidden={pending ? 'true' : undefined}
		>
			<IdleIcon class={iconSizeClass} aria-hidden="true" />
			<span>{idleText}</span>
		</span>
		<span
			class={[
				'col-start-1 row-start-1 inline-flex items-center justify-center',
				gapClass,
				!pending && 'invisible'
			]}
			aria-hidden={!pending ? 'true' : undefined}
		>
			{#if pending}
				<Spinner class={iconSizeClass} />
			{:else}
				<span class={['shrink-0', iconSizeClass]} aria-hidden="true"></span>
			{/if}
			<span>{pendingText}</span>
		</span>
	</span>
{/snippet}

<div class="flex flex-col gap-4">
	<Card.Root>
		<Card.Header>
			<div class="flex flex-wrap items-center justify-between gap-3">
				<div>
					<Card.Title>{m.pets_title()}</Card.Title>
					<Card.Description>{m.pets_description()}</Card.Description>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<Badge variant="secondary">
						{m.pets_count({ count: String(pets.length) })}
					</Badge>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={loading}
						onclick={() => loadPets(selectedStatus)}
					>
						{@render stableSubmitLabel(
							loading,
							m.pets_refresh_button(),
							m.pets_refreshing(),
							'gap-1.5',
							'size-4',
							RefreshCwIcon
						)}
					</Button>
				</div>
			</div>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			{#if shownError}
				<Alert.Root variant="destructive">
					<CircleAlertIcon class="size-4" aria-hidden="true" />
					<Alert.Description class="flex flex-wrap items-center justify-between gap-2">
						<span>{shownError}</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={loading}
							onclick={() => loadPets(selectedStatus)}
						>
							{m.pets_retry_button()}
						</Button>
					</Alert.Description>
				</Alert.Root>
			{/if}

			{#if statusMessage}
				<Alert.Root>
					<Alert.Description>{statusMessage}</Alert.Description>
				</Alert.Root>
			{/if}

			<div class="flex flex-wrap items-center justify-between gap-3">
				<fieldset
					class="flex flex-wrap items-center gap-1.5 border-0 p-0"
					aria-label={m.pets_filter_label()}
				>
					{#each PET_STATUSES as status (status)}
						<Button
							type="button"
							size="sm"
							variant={selectedStatus === status ? 'default' : 'outline'}
							aria-pressed={selectedStatus === status}
							onclick={() => handleSelectStatus(status)}
						>
							{statusLabel(status)}
						</Button>
					{/each}
				</fieldset>
				{#if apiBaseUrl}
					<p class="text-xs text-muted-foreground">
						{m.pets_endpoint_label({ url: apiBaseUrl })}
					</p>
				{/if}
			</div>

			<form onsubmit={handleCreate} class="flex flex-wrap gap-2">
				<Input
					name="name"
					class="min-w-48 flex-1"
					placeholder={m.pets_name_placeholder()}
					maxlength={120}
					disabled={creating}
					required
					bind:value={newName}
				/>
				<NativeSelect.Root
					aria-label={m.pets_status_aria()}
					disabled={creating}
					bind:value={newStatus}
				>
					{#each PET_STATUSES as status (status)}
						<NativeSelect.Option value={status}>{statusLabel(status)}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
				<Button type="submit" disabled={creating || !newName.trim()}>
					{@render stableSubmitLabel(
						creating,
						m.pets_add_button(),
						m.pets_adding(),
						'gap-1.5',
						'size-4',
						PlusIcon
					)}
				</Button>
			</form>

			<p class="text-xs text-muted-foreground">{m.pets_sandbox_note()}</p>

			{#if truncated}
				<p class="text-xs text-muted-foreground">
					{m.pets_truncated_note({
						shown: String(pets.length),
						total: String(totalReceived)
					})}
				</p>
			{/if}

			{#if loading}
				<div class="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
					<Spinner />
					<span>{m.common_loading()}</span>
				</div>
			{:else if pets.length === 0}
				{#if !loadError}
					<p class="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
						{m.pets_empty()}
					</p>
				{/if}
			{:else}
				<ul class="divide-y divide-border rounded-lg border">
					{#each pets as pet (pet.id)}
						{@const rowPending = pendingActions[pet.id]}
						<li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
							{#if editingId === pet.id}
								<form
									onsubmit={(e) => handleUpdate(e, pet.id)}
									class="flex flex-1 flex-wrap items-center gap-2"
								>
									<Input
										class="min-w-40 flex-1"
										maxlength={120}
										disabled={rowPending === 'update'}
										required
										bind:value={editingName}
									/>
									<NativeSelect.Root
										size="sm"
										aria-label={m.pets_status_aria()}
										disabled={rowPending === 'update'}
										bind:value={editingStatus}
									>
										{#each PET_STATUSES as status (status)}
											<NativeSelect.Option value={status}>
												{statusLabel(status)}
											</NativeSelect.Option>
										{/each}
									</NativeSelect.Root>
									<Button type="submit" size="sm" disabled={rowPending === 'update'}>
										{@render stableSubmitLabel(
											rowPending === 'update',
											m.common_save(),
											m.common_saving(),
											'gap-1',
											'size-3.5',
											CheckIcon
										)}
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={rowPending === 'update'}
										onclick={cancelEditing}
									>
										<XIcon data-icon="inline-start" aria-hidden="true" />
										{m.common_cancel()}
									</Button>
								</form>
							{:else}
								<div class="flex min-w-0 flex-1 items-center gap-3">
									<div class="min-w-0 flex-1">
										<div class="flex flex-wrap items-center gap-2">
											<p class="truncate text-sm font-medium">{pet.name}</p>
											<Badge variant={statusBadgeVariant(pet.status)}>
												{statusLabel(pet.status)}
											</Badge>
										</div>
										<p class="text-xs text-muted-foreground">
											{pet.categoryName
												? m.pets_item_meta_with_category({
														id: pet.id,
														category: pet.categoryName
													})
												: m.pets_item_meta({ id: pet.id })}
										</p>
									</div>
								</div>
								<div class="flex items-center gap-1">
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.pets_edit_aria({ name: pet.name })}
										disabled={Boolean(rowPending) || isSavingEdit}
										onclick={() => startEditing(pet)}
									>
										<PencilIcon aria-hidden="true" />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.pets_delete_aria({ name: pet.name })}
										disabled={Boolean(rowPending)}
										class="text-destructive hover:text-destructive"
										onclick={() => handleDelete(pet)}
									>
										{#if rowPending === 'delete'}
											<Spinner />
										{:else}
											<Trash2Icon aria-hidden="true" />
										{/if}
									</Button>
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
