<script lang="ts">
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import type { NavItem } from '#lib/nav.js';
import { m } from '#lib/paraglide/messages.js';
import { page } from '$app/state';

let { items }: { items: NavItem[] } = $props();
</script>

<Sidebar.Group>
	<Sidebar.GroupLabel>{m.nav_group_workspace()}</Sidebar.GroupLabel>
	<Sidebar.Menu>
		{#each items as item (item.url)}
			<Sidebar.MenuItem>
				<Sidebar.MenuButton isActive={page.url.pathname === item.url}>
					{#snippet child({ props })}
						<a href={item.url} {...props}>
							<item.icon aria-hidden="true" />
							<span>{item.title}</span>
						</a>
					{/snippet}
				</Sidebar.MenuButton>
			</Sidebar.MenuItem>
		{/each}
	</Sidebar.Menu>
</Sidebar.Group>
