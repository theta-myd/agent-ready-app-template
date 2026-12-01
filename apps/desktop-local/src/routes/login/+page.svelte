<script lang="ts">
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import EyeIcon from '@lucide/svelte/icons/eye';
import EyeOffIcon from '@lucide/svelte/icons/eye-off';
import GalleryVerticalEndIcon from '@lucide/svelte/icons/gallery-vertical-end';
import InfoIcon from '@lucide/svelte/icons/info';
import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
import LanguageToggle from '#lib/components/language-toggle.svelte';
import ThemeToggle from '#lib/components/theme-toggle.svelte';
import * as Alert from '#lib/components/ui/alert/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '#lib/components/ui/field/index.js';
import { Input } from '#lib/components/ui/input/index.js';
import { extractErrorMessage } from '#lib/ipc/types.js';
import { m } from '#lib/paraglide/messages.js';
import { authStore } from '#lib/state/auth.svelte.js';
import { goto } from '$app/navigation';

let email = $state('');
let displayName = $state('');
let password = $state('');
let showPassword = $state(false);
let submitting = $state(false);
let errorMessage = $state<string | null>(null);

const isSetup = $derived(authStore.state === 'setup_required');

$effect(() => {
	if (authStore.initialized && authStore.state === 'authenticated') {
		void goto('/');
	}
});

function fillDevCredentials() {
	if (!authStore.devHint) return;
	email = authStore.devHint.email;
	password = authStore.devHint.password;
	errorMessage = null;
}

async function handleSubmit(event: SubmitEvent) {
	event.preventDefault();
	if (submitting) return;
	errorMessage = null;
	submitting = true;
	try {
		if (isSetup) {
			await authStore.setupInitialUser(email, displayName, password);
		} else {
			await authStore.login(email, password);
		}
		await goto('/');
	} catch (err) {
		errorMessage = extractErrorMessage(err, m.error_generic());
	} finally {
		submitting = false;
	}
}
</script>

<svelte:head>
	<title>{m.login_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
	<div class="flex w-full max-w-sm flex-col gap-6">
		<div class="flex items-center gap-2 self-center font-medium">
			<div
				class="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"
			>
				<GalleryVerticalEndIcon class="size-4" aria-hidden="true" />
			</div>
			<span>{m.app_name()}</span>
		</div>

		<Card.Root>
			<Card.Header class="text-center">
				<div class="relative flex items-center justify-center px-16">
					<Card.Title class="text-xl">
						{isSetup ? m.login_setup_title() : m.login_title()}
					</Card.Title>
					<div class="absolute inset-e-0 flex items-center gap-1">
						<LanguageToggle />
						<ThemeToggle />
					</div>
				</div>
				<Card.Description>
					{isSetup ? m.login_setup_description() : m.login_description()}
				</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if !authStore.initialized}
					<div class="flex items-center justify-center py-8 text-sm text-muted-foreground">
						<LoaderCircleIcon class="me-2 size-4 animate-spin" aria-hidden="true" />
						<span>{m.common_loading()}</span>
					</div>
				{:else}
					<form onsubmit={handleSubmit} class="flex flex-col gap-4">
						{#if errorMessage}
							<Alert.Root variant="destructive">
								<CircleAlertIcon class="size-4" aria-hidden="true" />
								<Alert.Description>{errorMessage}</Alert.Description>
							</Alert.Root>
						{/if}

						{#if !isSetup && authStore.devHint}
							<Alert.Root>
								<InfoIcon class="size-4" aria-hidden="true" />
								<Alert.Title>{m.login_dev_hint_title()}</Alert.Title>
								<Alert.Description class="flex flex-col gap-2">
									<span class="font-mono text-xs">
										{m.login_dev_hint_body({
											email: authStore.devHint.email,
											password: authStore.devHint.password
										})}
									</span>
									<div>
										<Button type="button" variant="outline" size="sm" onclick={fillDevCredentials}>
											{m.login_dev_hint_fill()}
										</Button>
									</div>
								</Alert.Description>
							</Alert.Root>
						{/if}

						<FieldGroup>
							<Field>
								<FieldLabel for="login-email">{m.login_email_label()}</FieldLabel>
								<Input
									id="login-email"
									name="email"
									type="email"
									autocomplete="username"
									spellcheck={false}
									placeholder={m.login_email_placeholder()}
									required
									bind:value={email}
								/>
							</Field>

							{#if isSetup}
								<Field>
									<FieldLabel for="setup-display-name">
										{m.login_display_name_label()}
									</FieldLabel>
									<Input
										id="setup-display-name"
										name="displayName"
										type="text"
										autocomplete="name"
										placeholder={m.login_display_name_placeholder()}
										required
										bind:value={displayName}
									/>
								</Field>
							{/if}

							<Field>
								<FieldLabel for="login-password">
									{isSetup ? m.login_new_password_label() : m.login_password_label()}
								</FieldLabel>
								<div class="relative flex items-center">
									<Input
										id="login-password"
										name="password"
										type={showPassword ? 'text' : 'password'}
										autocomplete={isSetup ? 'new-password' : 'current-password'}
										placeholder={m.login_password_placeholder()}
										minlength={isSetup ? 8 : undefined}
										required
										class="pe-10"
										bind:value={password}
									/>
									<button
										type="button"
										class="absolute inset-e-2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
										aria-label={showPassword ? m.login_hide_password() : m.login_show_password()}
										aria-pressed={showPassword}
										onclick={() => {
											showPassword = !showPassword;
										}}
									>
										{#if showPassword}
											<EyeOffIcon class="size-4" aria-hidden="true" />
										{:else}
											<EyeIcon class="size-4" aria-hidden="true" />
										{/if}
									</button>
								</div>
								{#if isSetup}
									<FieldDescription>{m.login_password_min_hint()}</FieldDescription>
								{/if}
							</Field>

							<Button type="submit" class="w-full" disabled={submitting}>
								{#if submitting}
									<LoaderCircleIcon class="me-2 size-4 animate-spin" aria-hidden="true" />
									{isSetup ? m.login_setup_submitting() : m.login_submitting()}
								{:else}
									{isSetup ? m.login_setup_submit() : m.login_submit()}
								{/if}
							</Button>
						</FieldGroup>
					</form>

					{#if !isSetup}
						<p class="mt-4 text-center text-xs leading-relaxed text-muted-foreground">
							{m.login_forgot_note()}
						</p>
					{/if}
				{/if}
			</Card.Content>
		</Card.Root>
	</div>
</div>
