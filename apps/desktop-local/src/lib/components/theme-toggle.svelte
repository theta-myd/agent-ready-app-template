<script lang="ts">
import MoonIcon from '@lucide/svelte/icons/moon';
import SunIcon from '@lucide/svelte/icons/sun';
import { buttonVariants } from '#lib/components/ui/button/index.js';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import { m } from '#lib/paraglide/messages.js';
import ThemeMenuItems from './theme-menu-items.svelte';
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
		aria-label={m.theme_toggle()}
	>
		<SunIcon
			class="scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90"
			aria-hidden="true"
		/>
		<MoonIcon
			class="absolute scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0"
			aria-hidden="true"
		/>
		<span class="sr-only">{m.theme_toggle()}</span>
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end">
		<ThemeMenuItems />
	</DropdownMenu.Content>
</DropdownMenu.Root>
