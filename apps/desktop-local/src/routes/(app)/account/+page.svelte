<script lang="ts">
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import EyeIcon from '@lucide/svelte/icons/eye';
import EyeOffIcon from '@lucide/svelte/icons/eye-off';
import InfoIcon from '@lucide/svelte/icons/info';
import * as Alert from '#lib/components/ui/alert/index.js';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { Field, FieldGroup, FieldLabel } from '#lib/components/ui/field/index.js';
import { Input } from '#lib/components/ui/input/index.js';
import { Spinner } from '#lib/components/ui/spinner/index.js';
import { ipcClient } from '#lib/ipc/client.js';
import { extractErrorMessage } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';
import { authStore } from '#lib/state/auth.svelte.js';

let currentPassword = $state('');
let newPassword = $state('');
let showPasswords = $state(false);
let saving = $state(false);
let errorMessage = $state<string | null>(null);
let successMessage = $state<string | null>(null);

async function handleChangePassword(event: SubmitEvent) {
	event.preventDefault();
	if (saving) return;
	saving = true;
	errorMessage = null;
	successMessage = null;
	try {
		await ipcClient.changePassword(currentPassword, newPassword);
		currentPassword = '';
		newPassword = '';
		successMessage = m.account_password_success();
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		saving = false;
	}
}
</script>

<svelte:head>
	<title>{m.account_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex max-w-2xl flex-col gap-4">
	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<div>
					<Card.Title>{m.account_title()}</Card.Title>
					<Card.Description>{m.account_description()}</Card.Description>
				</div>
				{#if authStore.user}
					<Badge variant="secondary">
						{m.account_role_label({ role: authStore.user.role })}
					</Badge>
				{/if}
			</div>
		</Card.Header>
		{#if authStore.user}
			<Card.Content class="flex flex-col gap-1 text-sm">
				<div class="font-medium">{authStore.user.displayName}</div>
				<div class="text-muted-foreground">{authStore.user.email}</div>
			</Card.Content>
		{/if}
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>{m.account_password_title()}</Card.Title>
			<Card.Description>{m.account_password_description()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<form onsubmit={handleChangePassword} class="flex flex-col gap-4">
				{#if errorMessage}
					<Alert.Root variant="destructive">
						<CircleAlertIcon class="size-4" aria-hidden="true" />
						<Alert.Description>{errorMessage}</Alert.Description>
					</Alert.Root>
				{/if}

				{#if successMessage}
					<Alert.Root>
						<Alert.Description>{successMessage}</Alert.Description>
					</Alert.Root>
				{/if}

				<FieldGroup>
					<Field>
						<FieldLabel for="current-password">
							{m.account_current_password_label()}
						</FieldLabel>
						<div class="relative flex items-center">
							<Input
								id="current-password"
								name="currentPassword"
								type={showPasswords ? 'text' : 'password'}
								autocomplete="current-password"
								required
								class="pe-10"
								bind:value={currentPassword}
							/>
							<button
								type="button"
								class="absolute inset-e-2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
								aria-label={showPasswords ? m.login_hide_password() : m.login_show_password()}
								aria-pressed={showPasswords}
								onclick={() => {
									showPasswords = !showPasswords;
								}}
							>
								{#if showPasswords}
									<EyeOffIcon class="size-4" aria-hidden="true" />
								{:else}
									<EyeIcon class="size-4" aria-hidden="true" />
								{/if}
							</button>
						</div>
					</Field>

					<Field>
						<FieldLabel for="new-password">{m.account_new_password_label()}</FieldLabel>
						<Input
							id="new-password"
							name="newPassword"
							type={showPasswords ? 'text' : 'password'}
							autocomplete="new-password"
							minlength={8}
							required
							bind:value={newPassword}
						/>
					</Field>

					<div>
						<Button type="submit" disabled={saving}>
							{#if saving}
								<Spinner data-icon="inline-start" />
								{m.common_saving()}
							{:else}
								{m.account_password_submit()}
							{/if}
						</Button>
					</div>
				</FieldGroup>
			</form>
		</Card.Content>
	</Card.Root>

	<Alert.Root>
		<InfoIcon class="size-4" aria-hidden="true" />
		<Alert.Title>{m.account_recovery_title()}</Alert.Title>
		<Alert.Description>{m.account_recovery_body()}</Alert.Description>
	</Alert.Root>
</div>
