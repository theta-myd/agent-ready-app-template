<script lang="ts">
import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
import FileQuestionMarkIcon from '@lucide/svelte/icons/file-question-mark';
import GalleryVerticalEndIcon from '@lucide/svelte/icons/gallery-vertical-end';
import HouseIcon from '@lucide/svelte/icons/house';
import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
import { Badge } from '#lib/components/ui/badge/index.js';
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import { page } from '$app/state';

const status = $derived(page.status || 500);
const rawMessage = $derived(page.error?.message?.trim() ?? '');

const copy = $derived.by(() => {
	if (status === 404) {
		return {
			title: m.error_404_title(),
			description: m.error_404_desc()
		};
	}
	if (status === 403 || status === 401) {
		return {
			title: m.error_403_title(),
			description: m.error_403_desc()
		};
	}
	return {
		title: m.error_500_title(),
		description: m.error_500_desc()
	};
});

const showDetail = $derived(
	rawMessage.length > 0 &&
		rawMessage.toLowerCase() !== 'not found' &&
		rawMessage.toLowerCase() !== copy.title.toLowerCase()
);

function goBack() {
	if (typeof window !== 'undefined' && window.history.length > 1) {
		window.history.back();
	}
}
</script>

<svelte:head>
	<title>
		{m.error_page_title({ status: String(status), title: copy.title, appName: m.app_name() })}
	</title>
</svelte:head>

<div class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
	<div class="flex w-full max-w-md flex-col gap-6">
		<a href="/" class="flex items-center gap-2 self-center font-medium">
			<div
				class="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"
			>
				<GalleryVerticalEndIcon class="size-4" aria-hidden="true" />
			</div>
			{m.app_name()}
		</a>

		<Card.Root class="text-center">
			<Card.Header class="items-center gap-3">
				<div
					class="flex size-12 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground"
				>
					{#if status === 404}
						<FileQuestionMarkIcon class="size-6" aria-hidden="true" />
					{:else if status === 401 || status === 403}
						<ShieldAlertIcon class="size-6" aria-hidden="true" />
					{:else}
						<CircleAlertIcon class="size-6 text-destructive" aria-hidden="true" />
					{/if}
				</div>
				<div class="flex flex-col items-center gap-1.5">
					<Badge variant={status >= 500 ? 'destructive' : 'secondary'} class="font-mono">
						HTTP {status}
					</Badge>
					<Card.Title class="text-xl">{copy.title}</Card.Title>
					<Card.Description>{copy.description}</Card.Description>
				</div>
			</Card.Header>

			{#if showDetail}
				<Card.Content class="pt-0">
					<p
						class="rounded-md border border-border bg-muted/50 px-3 py-2 font-mono text-xs text-muted-foreground"
					>
						{rawMessage}
					</p>
				</Card.Content>
			{/if}

			<Card.Footer class="flex flex-wrap justify-center gap-2">
				<Button type="button" variant="outline" onclick={goBack}>
					<ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
					{m.error_go_back()}
				</Button>
				<Button href="/">
					<HouseIcon data-icon="inline-start" aria-hidden="true" />
					{m.error_back_home()}
				</Button>
			</Card.Footer>
		</Card.Root>
	</div>
</div>
