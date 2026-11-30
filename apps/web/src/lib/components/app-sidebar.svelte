<script lang="ts">
import GalleryVerticalEndIcon from '@lucide/svelte/icons/gallery-vertical-end';
import type { ComponentProps } from 'svelte';
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import { buildNav } from '#lib/nav.js';
import { m } from '#lib/paraglide/messages.js';
import NavMain from './nav-main.svelte';
import NavProjects from './nav-projects.svelte';
import NavUser from './nav-user.svelte';

interface Props extends ComponentProps<typeof Sidebar.Root> {
	user: {
		name: string;
		email: string;
		image?: string | null;
	};
	architectureVariant?: 'light' | 'standard';
	lightDatastoreProvider?: 'firestore' | 'dsql' | 'cosmos';
	activeTenant?: {
		name: string;
		slug: string;
		isPersonal: boolean;
	} | null;
}

let {
	user,
	architectureVariant = 'light',
	lightDatastoreProvider = 'firestore',
	activeTenant = null,
	ref = $bindable(null),
	collapsible = 'icon',
	...restProps
}: Props = $props();

// Navigation items live in #lib/nav.ts (add a screen to `workspaceItems` there).
const navData = $derived(buildNav(architectureVariant, lightDatastoreProvider));
</script>

<Sidebar.Root bind:ref {collapsible} {...restProps}>
	<Sidebar.Header class="h-12 justify-center">
		<Sidebar.Menu>
			<Sidebar.MenuItem>
				<Sidebar.MenuButton class="data-[slot=sidebar-menu-button]:p-1.5!">
					{#snippet child({ props })}
						<a href="/" {...props}>
							<GalleryVerticalEndIcon class="size-5!" />
							<span class="truncate text-base font-semibold">
								{activeTenant ? activeTenant.name : m.app_name()}
							</span>
						</a>
					{/snippet}
				</Sidebar.MenuButton>
			</Sidebar.MenuItem>
		</Sidebar.Menu>
	</Sidebar.Header>
	<Sidebar.Content>
		<NavMain items={navData.navMain} />
		<NavProjects projects={navData.projects} />
	</Sidebar.Content>
	<Sidebar.Footer>
		<NavUser {user} />
	</Sidebar.Footer>
	<Sidebar.Rail />
</Sidebar.Root>
