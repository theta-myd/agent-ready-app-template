<script lang="ts">
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import type { PageProps } from './$types';

let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{m.mock_page_title({ appName: m.app_name() })}</title>
</svelte:head>

<div class="flex flex-col gap-4">
	<Card.Root>
		<Card.Header>
			<Card.Title>{m.mock_title()}</Card.Title>
			<Card.Description>{m.mock_description()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-6">
			{#each data.screens as screen (screen.id)}
				<section class="flex flex-col gap-2" data-testid="mock-screen">
					<h2 class="text-base font-medium">{screen.id} {screen.name}</h2>
					<ul class="flex flex-col gap-1 text-sm">
						{#each screen.states as state (state.id)}
							<li>
								<a
									class="underline underline-offset-4"
									href={`${screen.path}?state=${encodeURIComponent(state.id)}`}
									>{state.label}</a
								>
							</li>
						{/each}
					</ul>
				</section>
			{:else}
				<p class="text-sm text-muted-foreground" data-testid="mock-empty">{m.mock_empty()}</p>
			{/each}
		</Card.Content>
	</Card.Root>
</div>
