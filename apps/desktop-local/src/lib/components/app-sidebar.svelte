<script lang="ts">
import GalleryVerticalEndIcon from '@lucide/svelte/icons/gallery-vertical-end';
import type { ComponentProps } from 'svelte';
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import type { UserProfile } from '#lib/ipc/types.js';
import { buildNav } from '#lib/nav.js';
import { m } from '#lib/paraglide/messages.js';
import { afterNavigate } from '$app/navigation';
import NavMain from './nav-main.svelte';
import NavUser from './nav-user.svelte';

interface Props extends ComponentProps<typeof Sidebar.Root> {
	user: UserProfile;
}

let { user, ref = $bindable(null), collapsible = 'icon', ...restProps }: Props = $props();

const navItems = $derived(buildNav());
const sidebar = Sidebar.useSidebar();

afterNavigate(() => {
	sidebar.setOpenMobile(false);
});
</script>

<Sidebar.Root bind:ref {collapsible} {...restProps}>
	<Sidebar.Header class="h-12 justify-center">
		<Sidebar.Menu>
			<Sidebar.MenuItem>
				<Sidebar.MenuButton class="data-[slot=sidebar-menu-button]:p-1.5!">
					{#snippet child({ props })}
						<a href="/" {...props}>
							<GalleryVerticalEndIcon class="size-5!" aria-hidden="true" />
							<span class="truncate text-base font-semibold">{m.app_name()}</span>
						</a>
					{/snippet}
				</Sidebar.MenuButton>
			</Sidebar.MenuItem>
		</Sidebar.Menu>
	</Sidebar.Header>
	<Sidebar.Content>
		<NavMain items={navItems} />
	</Sidebar.Content>
	<Sidebar.Footer>
		<NavUser {user} />
	</Sidebar.Footer>
	<Sidebar.Rail />
</Sidebar.Root>
