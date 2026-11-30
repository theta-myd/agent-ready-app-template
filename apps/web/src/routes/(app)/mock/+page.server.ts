// Index of mock screens: every screen × state listed in src/lib/mock/screens.json.
// 404 unless ENABLE_MOCK_SCREENS=true (see #lib/server/mock.ts).
import { type MockManifest, mockIndex } from '#lib/server/mock.js';
import type { PageServerLoad } from './$types';

// Loaded through a glob so the app builds while the manifest does not exist yet.
const manifests = import.meta.glob<MockManifest>('/src/lib/mock/screens.json', {
	eager: true,
	import: 'default'
});

export const load: PageServerLoad = ({ setHeaders }) => {
	const screens = mockIndex(Object.values(manifests)[0]);
	setHeaders({ 'cache-control': 'no-store' });
	return { screens };
};
