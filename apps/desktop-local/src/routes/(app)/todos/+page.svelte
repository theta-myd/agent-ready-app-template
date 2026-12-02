<script lang="ts">
import CheckIcon from '@lucide/svelte/icons/check';
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import DownloadIcon from '@lucide/svelte/icons/download';
import PencilIcon from '@lucide/svelte/icons/pencil';
import PlusIcon from '@lucide/svelte/icons/plus';
import Trash2Icon from '@lucide/svelte/icons/trash-2';
import UploadIcon from '@lucide/svelte/icons/upload';
import XIcon from '@lucide/svelte/icons/x';
import { onMount } from 'svelte';
import * as Alert from '#lib/components/ui/alert/index.js';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { Input } from '#lib/components/ui/input/index.js';
import { Spinner } from '#lib/components/ui/spinner/index.js';
import { ipcClient } from '#lib/ipc/client.js';
import { extractErrorMessage, type TodoItem } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

let todos = $state<TodoItem[]>([]);
let loading = $state(true);
let newTitle = $state('');
let creating = $state(false);
let busyIo = $state<'export' | 'import' | null>(null);
let editingId = $state<string | null>(null);
let editingTitle = $state('');
let pendingActions = $state<Record<string, 'toggle' | 'update' | 'delete'>>({});
let errorMessage = $state<string | null>(null);
let statusMessage = $state<string | null>(null);

const completedCount = $derived(todos.filter((t) => t.completed).length);
const isSavingEdit = $derived(editingId !== null && pendingActions[editingId] === 'update');

function formatUpdatedAt(value: string): string {
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) {
		return value;
	}
	return new Intl.DateTimeFormat(getLocale(), {
		dateStyle: 'medium',
		timeStyle: 'short'
	}).format(parsed);
}

async function reloadTodos() {
	loading = true;
	errorMessage = null;
	try {
		todos = await ipcClient.listTodos();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		loading = false;
	}
}

onMount(() => {
	void reloadTodos();
});

async function handleCreate(event: SubmitEvent) {
	event.preventDefault();
	if (creating) return;
	const trimmed = newTitle.trim();
	if (!trimmed) return;
	creating = true;
	errorMessage = null;
	statusMessage = null;
	try {
		const created = await ipcClient.createTodo(trimmed);
		todos = [created, ...todos];
		newTitle = '';
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		creating = false;
	}
}

async function handleToggle(todo: TodoItem) {
	if (pendingActions[todo.id]) return;
	pendingActions[todo.id] = 'toggle';
	errorMessage = null;
	try {
		const updated = await ipcClient.toggleTodo(todo.id, !todo.completed);
		todos = todos.map((item) => (item.id === updated.id ? updated : item));
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingActions[todo.id];
	}
}

function startEditing(todo: TodoItem) {
	if (isSavingEdit || pendingActions[todo.id]) return;
	editingId = todo.id;
	editingTitle = todo.title;
	errorMessage = null;
}

function cancelEditing() {
	editingId = null;
	editingTitle = '';
}

async function handleUpdate(event: SubmitEvent, todoId: string) {
	event.preventDefault();
	if (pendingActions[todoId]) return;
	pendingActions[todoId] = 'update';
	errorMessage = null;
	try {
		const updated = await ipcClient.updateTodoTitle(todoId, editingTitle);
		todos = todos.map((item) => (item.id === updated.id ? updated : item));
		cancelEditing();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingActions[todoId];
	}
}

async function handleDelete(todoId: string) {
	if (pendingActions[todoId]) return;
	pendingActions[todoId] = 'delete';
	errorMessage = null;
	try {
		await ipcClient.deleteTodo(todoId);
		todos = todos.filter((item) => item.id !== todoId);
		if (editingId === todoId) cancelEditing();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingActions[todoId];
	}
}

async function handleExport() {
	if (busyIo) return;
	busyIo = 'export';
	errorMessage = null;
	statusMessage = null;
	try {
		const res = await ipcClient.exportTodosJson();
		statusMessage = res.cancelled
			? m.todos_dialog_cancelled()
			: m.todos_export_success({
					count: String(res.exportedCount),
					fileName: res.fileName ?? 'todos-export.json'
				});
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		busyIo = null;
	}
}

async function handleImport() {
	if (busyIo) return;
	busyIo = 'import';
	errorMessage = null;
	statusMessage = null;
	try {
		const res = await ipcClient.importTodosJson();
		if (res.cancelled) {
			statusMessage = m.todos_dialog_cancelled();
		} else {
			statusMessage = m.todos_import_success({ count: String(res.importedCount) });
			await reloadTodos();
		}
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		busyIo = null;
	}
}
</script>

<svelte:head>
	<title>{m.todos_page_title({ appName: m.app_name() })}</title>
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
					<Card.Title>{m.todos_title()}</Card.Title>
					<Card.Description>{m.todos_description()}</Card.Description>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<Badge variant="secondary">
						{m.todos_completed_count({
							completed: String(completedCount),
							total: String(todos.length)
						})}
					</Badge>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busyIo !== null}
						onclick={handleExport}
					>
						{@render stableSubmitLabel(
							busyIo === 'export',
							m.todos_export_button(),
							m.todos_exporting(),
							'gap-1.5',
							'size-4',
							DownloadIcon
						)}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busyIo !== null}
						onclick={handleImport}
					>
						{@render stableSubmitLabel(
							busyIo === 'import',
							m.todos_import_button(),
							m.todos_importing(),
							'gap-1.5',
							'size-4',
							UploadIcon
						)}
					</Button>
				</div>
			</div>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			{#if errorMessage}
				<Alert.Root variant="destructive">
					<CircleAlertIcon class="size-4" aria-hidden="true" />
					<Alert.Description>{errorMessage}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if statusMessage}
				<Alert.Root>
					<Alert.Description>{statusMessage}</Alert.Description>
				</Alert.Root>
			{/if}

			<form onsubmit={handleCreate} class="flex gap-2">
				<Input
					name="title"
					placeholder={m.todos_placeholder()}
					maxlength={200}
					disabled={creating}
					required
					bind:value={newTitle}
				/>
				<Button type="submit" disabled={creating || !newTitle.trim()}>
					{@render stableSubmitLabel(
						creating,
						m.todos_add_button(),
						m.todos_adding(),
						'gap-1.5',
						'size-4',
						PlusIcon
					)}
				</Button>
			</form>

			<p class="text-xs text-muted-foreground">{m.todos_import_note()}</p>

			{#if loading}
				<div class="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
					<Spinner />
					<span>{m.common_loading()}</span>
				</div>
			{:else if todos.length === 0}
				<p class="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
					{m.todos_empty()}
				</p>
			{:else}
				<ul class="divide-y divide-border rounded-lg border">
					{#each todos as todo (todo.id)}
						{@const rowPending = pendingActions[todo.id]}
						<li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
							{#if editingId === todo.id}
								<form
									onsubmit={(e) => handleUpdate(e, todo.id)}
									class="flex flex-1 items-center gap-2"
								>
									<Input
										maxlength={200}
										disabled={rowPending === 'update'}
										required
										bind:value={editingTitle}
									/>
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
									<Button
										type="button"
										variant={todo.completed ? 'secondary' : 'outline'}
										size="icon-sm"
										disabled={Boolean(rowPending)}
										aria-label={m.todos_toggle_aria({ title: todo.title })}
										aria-pressed={todo.completed}
										onclick={() => handleToggle(todo)}
									>
										{#if rowPending === 'toggle'}
											<Spinner />
										{:else if todo.completed}
											<CheckIcon aria-hidden="true" />
										{/if}
									</Button>
									<div class="min-w-0 flex-1">
										<p
											class={[
												'truncate text-sm font-medium',
												todo.completed && 'text-muted-foreground line-through'
											]}
										>
											{todo.title}
										</p>
										{#if todo.updatedAt}
											<p class="text-xs text-muted-foreground">
												{m.todos_updated_at({ timestamp: formatUpdatedAt(todo.updatedAt) })}
											</p>
										{/if}
									</div>
								</div>
								<div class="flex items-center gap-1">
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.todos_edit_aria({ title: todo.title })}
										disabled={Boolean(rowPending) || isSavingEdit}
										onclick={() => startEditing(todo)}
									>
										<PencilIcon aria-hidden="true" />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.todos_delete_aria({ title: todo.title })}
										disabled={Boolean(rowPending)}
										class="text-destructive hover:text-destructive"
										onclick={() => handleDelete(todo.id)}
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
