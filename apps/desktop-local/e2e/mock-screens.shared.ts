// Shared by e2e/mock-screens.spec.ts and its global setup.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { MockManifest } from '../src/lib/mock';

/** Same value as MOCK_STATE_ATTRIBUTE in src/lib/mock.ts (the attribute holds the encoded state id). */
export const MOCK_STATE_ATTRIBUTE = 'data-mock-state';

/** Same value as MOCK_SIGNED_OUT_PARAM in src/lib/mock.ts. */
export const MOCK_SIGNED_OUT_PARAM = 'mockSignedOut';

const appDir = path.join(import.meta.dirname, '..');

/** Screenshots: `<state>--<screen>-<width>.png`. */
export const MOCK_SHOTS_DIR = path.join(appDir, 'test-reports/mock');

const manifestFile = path.join(appDir, 'src/lib/mock/screens.json');

/** `src/lib/mock/screens.json`, or `undefined` while the project has no mock screens. */
export const manifest: MockManifest | undefined = existsSync(manifestFile)
	? (JSON.parse(readFileSync(manifestFile, 'utf8')) as MockManifest)
	: undefined;

export type Viewport = { width: number; height: number };

/**
 * The two sizes every state is captured at: the main window's minimum and default inner size. They are
 * read from `app.windows[0]` in `src-tauri/tauri.conf.json` when the window is configured there, and
 * otherwise from the window builder in `src-tauri/src/lib.rs` (`inner_size`, `min_inner_size`), so the
 * screenshots follow the window when its size changes. A size found in neither place falls back to the
 * template's value (900×600, 1280×820).
 */
function windowViewports(): Viewport[] {
	const tauriDir = path.join(appDir, 'src-tauri');
	const window = JSON.parse(readFileSync(path.join(tauriDir, 'tauri.conf.json'), 'utf8')).app
		?.windows?.[0];
	const builderFile = path.join(tauriDir, 'src/lib.rs');
	const builder = existsSync(builderFile) ? readFileSync(builderFile, 'utf8') : '';
	const size = (width: unknown, height: unknown): Viewport | undefined => {
		const viewport = { width: Math.round(Number(width)), height: Math.round(Number(height)) };
		return viewport.width > 0 && viewport.height > 0 ? viewport : undefined;
	};
	const fromBuilder = (method: string): Viewport | undefined => {
		const match = builder.match(
			new RegExp(`\\.${method}\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*\\)`)
		);
		return match ? size(match[1], match[2]) : undefined;
	};
	const minimum = size(window?.minWidth, window?.minHeight) ??
		fromBuilder('min_inner_size') ?? { width: 900, height: 600 };
	const initial = size(window?.width, window?.height) ??
		fromBuilder('inner_size') ?? { width: 1280, height: 820 };
	// The width is part of the screenshot file name, so two sizes of the same width count as one.
	return minimum.width === initial.width ? [initial] : [minimum, initial];
}

export const MOCK_VIEWPORTS: Viewport[] = windowViewports();
