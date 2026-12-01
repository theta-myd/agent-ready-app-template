<script lang="ts">
import { Button } from '#lib/components/ui/button/index.js';
import * as Card from '#lib/components/ui/card/index.js';
import { m } from '#lib/paraglide/messages.js';
import { page } from '$app/state';
</script>

<div class="flex min-h-svh items-center justify-center bg-muted p-6">
	<Card.Root class="w-full max-w-md">
		<Card.Header>
			<Card.Title>{page.status}</Card.Title>
			<Card.Description>{page.error?.message ?? m.error_generic()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<Button href="/">{m.nav_overview()}</Button>
		</Card.Content>
	</Card.Root>
</div>
