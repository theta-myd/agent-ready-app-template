<script lang="ts">
import GalleryVerticalEndIcon from '@lucide/svelte/icons/gallery-vertical-end';
import { m } from '#lib/paraglide/messages.js';
import type { PageProps } from './$types';
import LoginForm from './login-form.svelte';

let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{m.login_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
	<div class="flex w-full max-w-sm flex-col gap-6">
		<a href="/" class="flex items-center gap-2 self-center font-medium">
			<div
				class="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"
			>
				<GalleryVerticalEndIcon class="size-4" aria-hidden="true" />
			</div>
			{m.app_name()}
		</a>
		<LoginForm
			enableE2ePasswordAuth={data.enableE2ePasswordAuth}
			googleOAuthConfigured={data.googleOAuthConfigured}
			cognitoConfigured={data.cognitoConfigured}
			microsoftConfigured={data.microsoftConfigured}
			callbackError={data.callbackError}
		/>
	</div>
</div>
