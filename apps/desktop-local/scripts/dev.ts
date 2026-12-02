// Starts Tauri dev while forwarding the same resolved `DESKTOP_LOCAL_DEV_PORT` (default 5174)
// to both Vite (`strictPort: true`) and Tauri's `build.devUrl`, so parallel worktrees never
// collide with each other or with `apps/web` (port 5173).
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const appDir = resolve(import.meta.dir, '..');

function resolvePort(): number {
	const raw = process.env.DESKTOP_LOCAL_DEV_PORT?.trim();
	if (!raw) return 5174;
	const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
	if (!(port >= 1 && port <= 65535)) {
		throw new Error(
			`DESKTOP_LOCAL_DEV_PORT must be a TCP port (1-65535), got ${JSON.stringify(raw)}`
		);
	}
	return port;
}

const port = resolvePort();
const tauriConfigOverride = JSON.stringify({
	build: {
		devUrl: `http://localhost:${port}`,
		beforeDevCommand: 'bun run dev:web'
	}
});

const extraArgs = process.argv.slice(2);
const result = spawnSync('bunx', ['tauri', 'dev', '--config', tauriConfigOverride, ...extraArgs], {
	cwd: appDir,
	stdio: 'inherit',
	env: {
		...process.env,
		DESKTOP_LOCAL_DEV_PORT: String(port)
	}
});

if (result.error) {
	console.error(`Failed to launch tauri dev: ${result.error.message}`);
	process.exit(1);
}

process.exit(result.status ?? 0);
