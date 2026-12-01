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
import { ipcClient } from '#lib/ipc/client.js';
import { extractErrorMessage, type TodoItem } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';

let todos = $state<TodoItem[]>([]);
let loading = $state(true);
let newTitle = $state('');
let creating = $state(false);
let busyIo = $state<'export' | 'import' | null>(null);
let editingId = $state<string | null>(null);
let editingTitle = $state('');
let pendingRow = $state<Record<string, boolean>>({});
let errorMessage = $state<string | null>(null);
let statusMessage = $state<string | null>(null);

const completedCount = $derived(todos.filter((t) => t.completed).length);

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
	if (pendingRow[todo.id]) return;
	pendingRow[todo.id] = true;
	errorMessage = null;
	try {
		const updated = await ipcClient.toggleTodo(todo.id, !todo.completed);
		todos = todos.map((item) => (item.id === updated.id ? updated : item));
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingRow[todo.id];
	}
}

function startEditing(todo: TodoItem) {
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
	if (pendingRow[todoId]) return;
	pendingRow[todoId] = true;
	errorMessage = null;
	try {
		const updated = await ipcClient.updateTodoTitle(todoId, editingTitle);
		todos = todos.map((item) => (item.id === updated.id ? updated : item));
		cancelEditing();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingRow[todoId];
	}
}

async function handleDelete(todoId: string) {
	if (pendingRow[todoId]) return;
	pendingRow[todoId] = true;
	errorMessage = null;
	try {
		await ipcClient.deleteTodo(todoId);
		todos = todos.filter((item) => item.id !== todoId);
		if (editingId === todoId) cancelEditing();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		delete pendingRow[todoId];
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
						<DownloadIcon class="me-1.5 size-4" aria-hidden="true" />
						{m.todos_export_button()}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busyIo !== null}
						onclick={handleImport}
					>
						<UploadIcon class="me-1.5 size-4" aria-hidden="true" />
						{m.todos_import_button()}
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
					required
					bind:value={newTitle}
				/>
				<Button type="submit" disabled={creating || !newTitle.trim()}>
					<PlusIcon class="me-1.5 size-4" aria-hidden="true" />
					{m.todos_add_button()}
				</Button>
			</form>

			<p class="text-xs text-muted-foreground">{m.todos_import_note()}</p>

			{#if loading}
				<p class="py-6 text-center text-sm text-muted-foreground">{m.common_loading()}</p>
			{:else if todos.length === 0}
				<p class="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
					{m.todos_empty()}
				</p>
			{:else}
				<ul class="divide-y rounded-lg border">
					{#each todos as todo (todo.id)}
						<li class="flex items-center gap-3 px-3 py-2.5">
							<button
								type="button"
								class="flex size-5 shrink-0 items-center justify-center rounded border transition-colors {todo.completed
									? 'border-primary bg-primary text-primary-foreground'
									: 'border-input bg-background'}"
								aria-label={m.todos_toggle_aria({ title: todo.title })}
								aria-pressed={todo.completed}
								disabled={Boolean(pendingRow[todo.id])}
								onclick={() => handleToggle(todo)}
							>
								{#if todo.completed}
									<CheckIcon class="size-3.5" aria-hidden="true" />
								{/if}
							</button>

							{#if editingId === todo.id}
								<form
									onsubmit={(e) => handleUpdate(e, todo.id)}
									class="flex flex-1 items-center gap-2"
								>
									<Input maxlength={200} required bind:value={editingTitle} />
									<Button type="submit" size="sm" disabled={Boolean(pendingRow[todo.id])}>
										{m.common_save()}
									</Button>
									<Button type="button" variant="ghost" size="icon-sm" onclick={cancelEditing}>
										<XIcon class="size-4" aria-hidden="true" />
										<span class="sr-only">{m.common_cancel()}</span>
									</Button>
								</form>
							{:else}
								<span
									class="flex-1 text-sm {todo.completed
										? 'text-muted-foreground line-through'
										: ''}"
								>
									{todo.title}
								</span>
								<div class="flex items-center gap-1">
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.todos_edit_aria({ title: todo.title })}
										disabled={Boolean(pendingRow[todo.id])}
										onclick={() => startEditing(todo)}
									>
										<PencilIcon class="size-4" aria-hidden="true" />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={m.todos_delete_aria({ title: todo.title })}
										disabled={Boolean(pendingRow[todo.id])}
										onclick={() => handleDelete(todo.id)}
									>
										<Trash2Icon class="size-4" aria-hidden="true" />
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
