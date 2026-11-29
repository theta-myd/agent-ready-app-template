<script lang="ts">
import CheckIcon from '@lucide/svelte/icons/check';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import { getLocale, type Locale, setLocale } from '#lib/paraglide/runtime.js';

const languageOptions: ReadonlyArray<{ value: Locale; label: string }> = [
	{ value: 'en', label: 'English' },
	{ value: 'ja', label: '日本語' }
];

const currentLocale = $derived(getLocale());

function selectLocale(locale: Locale) {
	if (currentLocale !== locale) {
		setLocale(locale);
	}
}
</script>

{#each languageOptions as option (option.value)}
	<DropdownMenu.Item onclick={() => selectLocale(option.value)}>
		<span lang={option.value}>{option.label}</span>
		{#if currentLocale === option.value}
			<CheckIcon class="ms-auto" aria-hidden="true" />
		{/if}
	</DropdownMenu.Item>
{/each}
