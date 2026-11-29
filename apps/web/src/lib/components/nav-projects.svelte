<script lang="ts">
import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
import FolderIcon from '@lucide/svelte/icons/folder';
import ForwardIcon from '@lucide/svelte/icons/forward';
import Trash2Icon from '@lucide/svelte/icons/trash-2';
import type { Component } from 'svelte';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import { useSidebar } from '#lib/components/ui/sidebar/context.svelte.js';
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import { m } from '#lib/paraglide/messages.js';

let {
	projects
}: {
	projects: {
		name: string;
		url: string;
		icon: Component<{ class?: string }>;
	}[];
} = $props();

const sidebar = useSidebar();
</script>

<Sidebar.Group>
	<Sidebar.GroupLabel>{m.nav_group_projects()}</Sidebar.GroupLabel>
	<Sidebar.Menu>
		{#each projects as item (item.name)}
			<Sidebar.MenuItem>
				<Sidebar.MenuButton tooltipContent={item.name}>
					{#snippet child({ props })}
						<a href={item.url} {...props}>
							<item.icon />
							<span>{item.name}</span>
						</a>
					{/snippet}
				</Sidebar.MenuButton>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Sidebar.MenuAction showOnHover {...props}>
								<EllipsisIcon aria-hidden="true" />
								<span class="sr-only">{m.common_more()}</span>
							</Sidebar.MenuAction>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content
						class="w-48 rounded-lg"
						side={sidebar.isMobile ? 'bottom' : 'right'}
						align={sidebar.isMobile ? 'end' : 'start'}
					>
						<DropdownMenu.Item>
							<FolderIcon class="text-muted-foreground" aria-hidden="true" />
							<span>{m.nav_project_view()}</span>
						</DropdownMenu.Item>
						<DropdownMenu.Item>
							<ForwardIcon class="text-muted-foreground" aria-hidden="true" />
							<span>{m.nav_project_share()}</span>
						</DropdownMenu.Item>
						<DropdownMenu.Separator />
						<DropdownMenu.Item>
							<Trash2Icon class="text-muted-foreground" aria-hidden="true" />
							<span>{m.nav_project_delete()}</span>
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</Sidebar.MenuItem>
		{/each}
		<Sidebar.MenuItem>
			<Sidebar.MenuButton tooltipContent={m.common_more()} class="text-sidebar-foreground/70">
				<EllipsisIcon class="text-sidebar-foreground/70" aria-hidden="true" />
				<span>{m.common_more()}</span>
			</Sidebar.MenuButton>
		</Sidebar.MenuItem>
	</Sidebar.Menu>
</Sidebar.Group>
