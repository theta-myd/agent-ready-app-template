<script lang="ts">
import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
import AppSidebar from '#lib/components/app-sidebar.svelte';
import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
import { Separator } from '#lib/components/ui/separator/index.js';
import * as Sidebar from '#lib/components/ui/sidebar/index.js';
import { m } from '#lib/paraglide/messages.js';
import { authStore } from '#lib/state/auth.svelte.js';
import { goto } from '$app/navigation';
import { page } from '$app/state';
import type { LayoutProps } from './$types';

let { children }: LayoutProps = $props();

const pageTitles = $derived<Record<string, string>>({
	'/': m.nav_overview(),
	'/todos': m.nav_todos(),
	'/pets': m.nav_pets(),
	'/account': m.nav_account(),
	'/licenses': m.nav_licenses()
});

// A screen without an entry above (a new screen, the `/mock` index) is titled after its last path segment.
const currentTitle = $derived.by(() => {
	const pathname = page.url.pathname;
	if (pathname in pageTitles) return pageTitles[pathname];
	const segment = pathname.split('/').filter(Boolean).pop();
	return segment ? segment.charAt(0).toUpperCase() + segment.slice(1) : m.nav_overview();
});

$effect(() => {
	if (authStore.initialized && authStore.state !== 'authenticated') {
		void goto('/login');
	}
});
</script>

{#if !authStore.initialized || !authStore.user}
	<div
		class="flex min-h-svh items-center justify-center bg-background text-sm text-muted-foreground"
	>
		<LoaderCircleIcon class="me-2 size-4 animate-spin" aria-hidden="true" />
		<span>{m.common_loading()}</span>
	</div>
{:else}
	<Sidebar.Provider>
		<AppSidebar user={authStore.user} />
		<Sidebar.Inset>
			<header class="flex h-12 shrink-0 items-center gap-2 transition-[width,height] ease-linear">
				<div class="flex items-center gap-2 px-4">
					<Sidebar.Trigger class="-ms-1" />
					<Separator
						orientation="vertical"
						class="me-2 data-vertical:h-4 data-vertical:self-auto"
					/>
					<Breadcrumb.Root>
						<Breadcrumb.List>
							<Breadcrumb.Item class="hidden md:block">
								<Breadcrumb.Link href="/">{m.app_name()}</Breadcrumb.Link>
							</Breadcrumb.Item>
							<Breadcrumb.Separator class="hidden md:block" />
							<Breadcrumb.Item>
								<Breadcrumb.Page>{currentTitle}</Breadcrumb.Page>
							</Breadcrumb.Item>
						</Breadcrumb.List>
					</Breadcrumb.Root>
				</div>
			</header>

			<div class="flex flex-1 flex-col gap-4 p-4 pt-0">
				{@render children()}
			</div>
		</Sidebar.Inset>
	</Sidebar.Provider>
{/if}
