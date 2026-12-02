// Global setup for `bun run test:mock` (see playwright.config.ts): clears earlier screenshots so that
// renamed or removed states do not leave stale images behind. It runs after the dev server has started,
// so a run that cannot capture anything keeps the previous screenshots.
import { rmSync } from 'node:fs';
import { MOCK_SHOTS_DIR } from './mock-screens.shared';

export default function globalSetup(): void {
	rmSync(MOCK_SHOTS_DIR, { recursive: true, force: true });
}
