<script lang="ts">
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import type { PageProps } from './$types';

let { data }: PageProps = $props();
</script>

<!-- The load is not found unless mock screens are on; the guards let production builds drop the markup. -->
<svelte:head>
	{#if __MOCK_SCREENS__}
		<title>{m.mock_page_title({ appName: m.app_name() })}</title>
	{/if}
</svelte:head>

{#if __MOCK_SCREENS__}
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
						<!-- Full page loads: each screen starts from a fresh in-memory IPC mock, signed in or out as it needs. -->
						<ul class="flex flex-col gap-1 text-sm" data-sveltekit-reload>
							{#each screen.states as state (state.id)}
								<li>
									<a class="underline underline-offset-4" href={state.href}>{state.label}</a>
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
{/if}
