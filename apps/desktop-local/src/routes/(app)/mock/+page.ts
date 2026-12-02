// Index of mock screens: every screen × state listed in src/lib/mock/screens.json.
// Not found unless the dev server runs with ENABLE_MOCK_SCREENS=true (see #lib/mock.ts).
import { error } from '@sveltejs/kit';
import { type MockManifest, mockIndex } from '#lib/mock.js';
import type { PageLoad } from './$types';

// Loaded through a glob so the app builds while the manifest does not exist yet. The
// `__MOCK_SCREENS__` guards keep the manifest and `mockIndex` out of the production bundle.
const manifests = __MOCK_SCREENS__
	? import.meta.glob<MockManifest>('/src/lib/mock/screens.json', {
			eager: true,
			import: 'default'
		})
	: {};

export const load: PageLoad = () =>
	__MOCK_SCREENS__ ? { screens: mockIndex(Object.values(manifests)[0]) } : error(404);
