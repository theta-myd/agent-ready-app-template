<script lang="ts">
import BadgeCheckIcon from '@lucide/svelte/icons/badge-check';
import EllipsisVerticalIcon from '@lucide/svelte/icons/ellipsis-vertical';
import KeyRoundIcon from '@lucide/svelte/icons/key-round';
import LanguagesIcon from '@lucide/svelte/icons/languages';
import LogOutIcon from '@lucide/svelte/icons/log-out';
import MoonIcon from '@lucide/svelte/icons/moon';
import ScaleIcon from '@lucide/svelte/icons/scale';
import SunIcon from '@lucide/svelte/icons/sun';
import * as Avatar from '#lib/components/ui/avatar/index.js';
import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import { useSidebar } from '#lib/components/ui/sidebar/index.js';
import { m } from '#lib/paraglide/messages.js';
import { goto } from '$app/navigation';
import LanguageMenuItems from './language-menu-items.svelte';
import ThemeMenuItems from './theme-menu-items.svelte';

interface UserSummary {
	name: string;
	email: string;
	image?: string | null;
}

let { user, canManagePasskeys = false }: { user: UserSummary; canManagePasskeys?: boolean } =
	$props();
const sidebar = useSidebar();

const initials = $derived(
	user.name
		.split(/\s+/)
		.map((part) => part[0])
		.filter(Boolean)
		.slice(0, 2)
		.join('')
		.toUpperCase() || 'U'
);

let logoutForm: HTMLFormElement | undefined = $state();

function handleSignOut() {
	logoutForm?.submit();
}
</script>

<Sidebar.Menu>
	<Sidebar.MenuItem>
		<form
			method="POST"
			action="/logout"
			bind:this={logoutForm}
			class="hidden"
			aria-hidden="true"
		></form>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton
						size="lg"
						class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						{...props}
					>
						<Avatar.Root class="size-8 rounded-lg">
							{#if user.image}
								<Avatar.Image src={user.image} alt={user.name} />
							{/if}
							<Avatar.Fallback class="rounded-lg">{initials}</Avatar.Fallback>
						</Avatar.Root>
						<div class="grid flex-1 text-start text-sm leading-tight">
							<span class="truncate font-medium">{user.name}</span>
							<span class="truncate text-xs">{user.email}</span>
						</div>
						<EllipsisVerticalIcon class="ms-auto size-4" aria-hidden="true" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="w-(--bits-dropdown-menu-anchor-width) min-w-56 rounded-lg"
				side={sidebar.isMobile ? 'bottom' : 'right'}
				align="end"
				sideOffset={4}
			>
				<DropdownMenu.Label class="p-0 font-normal">
					<div class="flex items-center gap-2 px-1 py-1.5 text-start text-sm">
						<Avatar.Root class="size-8 rounded-lg">
							{#if user.image}
								<Avatar.Image src={user.image} alt={user.name} />
							{/if}
							<Avatar.Fallback class="rounded-lg">{initials}</Avatar.Fallback>
						</Avatar.Root>
						<div class="grid flex-1 text-start text-sm leading-tight">
							<span class="truncate font-medium">{user.name}</span>
							<span class="truncate text-xs">{user.email}</span>
						</div>
					</div>
				</DropdownMenu.Label>
				<DropdownMenu.Separator />
				<DropdownMenu.Group>
					<DropdownMenu.Item>
						<BadgeCheckIcon aria-hidden="true" />
						{m.nav_user_profile()}
					</DropdownMenu.Item>
					{#if canManagePasskeys}
						<DropdownMenu.Item
							onclick={() => {
								// Full navigation lets the Tauri desktop shell intercept `/account/passkey`
								// and open it directly in the OS browser instead of the WebView.
								window.location.assign('/account/passkey');
							}}
						>
							<KeyRoundIcon aria-hidden="true" />
							{m.nav_user_passkeys()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item onclick={() => goto('/licenses')}>
						<ScaleIcon aria-hidden="true" />
						{m.nav_user_licenses()}
					</DropdownMenu.Item>
					<DropdownMenu.Sub>
						<DropdownMenu.SubTrigger>
							<span class="relative inline-flex size-4 shrink-0 items-center justify-center">
								<SunIcon
									class="scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90"
									aria-hidden="true"
								/>
								<MoonIcon
									class="absolute scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0"
									aria-hidden="true"
								/>
							</span>
							<span>{m.theme_label()}</span>
						</DropdownMenu.SubTrigger>
						<DropdownMenu.SubContent>
							<ThemeMenuItems />
						</DropdownMenu.SubContent>
					</DropdownMenu.Sub>
					<DropdownMenu.Sub>
						<DropdownMenu.SubTrigger>
							<LanguagesIcon aria-hidden="true" />
							<span>{m.language_label()}</span>
						</DropdownMenu.SubTrigger>
						<DropdownMenu.SubContent>
							<LanguageMenuItems />
						</DropdownMenu.SubContent>
					</DropdownMenu.Sub>
				</DropdownMenu.Group>
				<DropdownMenu.Separator />
				<DropdownMenu.Item onclick={handleSignOut}>
					<LogOutIcon aria-hidden="true" />
					{m.nav_user_logout()}
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
