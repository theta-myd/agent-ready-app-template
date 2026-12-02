<script lang="ts">
import CheckIcon from '@lucide/svelte/icons/check';
import MonitorIcon from '@lucide/svelte/icons/monitor';
import MoonIcon from '@lucide/svelte/icons/moon';
import SunIcon from '@lucide/svelte/icons/sun';
import { resetMode, setMode, userPrefersMode } from 'mode-watcher';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import { m } from '#lib/paraglide/messages.js';

const themeOptions = $derived([
	{ value: 'light', label: m.theme_light(), icon: SunIcon, select: () => setMode('light') },
	{ value: 'dark', label: m.theme_dark(), icon: MoonIcon, select: () => setMode('dark') },
	{ value: 'system', label: m.theme_system(), icon: MonitorIcon, select: () => resetMode() }
] as const);
</script>

{#each themeOptions as option (option.value)}
	<DropdownMenu.Item onclick={option.select}>
		<option.icon aria-hidden="true" />
		<span>{option.label}</span>
		{#if userPrefersMode.current === option.value}
			<CheckIcon class="ms-auto" aria-hidden="true" />
		{/if}
	</DropdownMenu.Item>
{/each}
