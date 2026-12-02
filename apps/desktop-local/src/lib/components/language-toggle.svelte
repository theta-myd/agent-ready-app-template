<script lang="ts">
import LanguagesIcon from '@lucide/svelte/icons/languages';
import { buttonVariants } from '#lib/components/ui/button/index.js';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import { m } from '#lib/paraglide/messages.js';
import LanguageMenuItems from './language-menu-items.svelte';
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
		aria-label={m.language_toggle()}
	>
		<LanguagesIcon aria-hidden="true" />
		<span class="sr-only">{m.language_toggle()}</span>
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end">
		<LanguageMenuItems />
	</DropdownMenu.Content>
</DropdownMenu.Root>
