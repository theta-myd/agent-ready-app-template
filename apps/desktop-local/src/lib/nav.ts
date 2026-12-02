import KeyRoundIcon from '@lucide/svelte/icons/key-round';
import LayoutDashboardIcon from '@lucide/svelte/icons/layout-dashboard';
import ListTodoIcon from '@lucide/svelte/icons/list-todo';
import PawPrintIcon from '@lucide/svelte/icons/paw-print';
import ScaleIcon from '@lucide/svelte/icons/scale';
import type { Component } from 'svelte';
import { m } from '#lib/paraglide/messages.js';

export interface NavItem {
	title: string;
	url: string;
	icon: Component;
}

export function buildNav(): NavItem[] {
	return [
		{ title: m.nav_overview(), url: '/', icon: LayoutDashboardIcon },
		{ title: m.nav_todos(), url: '/todos', icon: ListTodoIcon },
		{ title: m.nav_pets(), url: '/pets', icon: PawPrintIcon },
		{ title: m.nav_account(), url: '/account', icon: KeyRoundIcon },
		{ title: m.nav_licenses(), url: '/licenses', icon: ScaleIcon }
	];
}
