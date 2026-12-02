#!/usr/bin/env bun
/**
 * Builds the slim "scaffold source" Release asset:
 *
 *   agent-ready-app-template-vX.Y.Z-scaffold-source.tar.gz
 *   agent-ready-app-template-vX.Y.Z-scaffold-source.tar.gz.sha256   (`sha256sum` format)
 *
 * The archive is the committed tree of one revision (`git archive`, so untracked and ignored files
 * never reach it) minus `SCAFFOLD_SOURCE_EXCLUSIONS`: files that `scripts/scaffold.ts` and
 * `scripts/init.ts` never read. Extracting it and running `bun <dir>/scripts/scaffold.ts ...` works
 * without GitHub access, because the scaffolder resolves the template root from its own location.
 * `scripts/pack-scaffold-source.test.ts` checks that scaffolding from the extracted archive matches
 * scaffolding from a full checkout of the same commit for every target.
 *
 * The archive keeps the committed symlinks (`apps/<app>/.claude/skills/<name>`), like a checkout. The
 * scaffolder does not copy them: it plans those links from the canonical `.agents/skills/`
 * directories, so an extraction that cannot create symlinks still scaffolds the same tree.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

export const ARCHIVE_BASENAME = 'agent-ready-app-template';

/** Default output directory, relative to the repository root (`dist/` is gitignored). */
export const DEFAULT_OUT_DIR = 'dist/scaffold-source';

export interface ScaffoldSourceExclusion {
	/** `Bun.Glob` pattern matched against repository-relative paths (forward slashes). */
	pattern: string;
	reason: string;
}

/**
 * The single list of paths left out of the scaffold source archive. Every pattern must match at
 * least one committed file, so a stale entry fails the build instead of lingering unnoticed.
 */
export const SCAFFOLD_SOURCE_EXCLUSIONS: readonly ScaffoldSourceExclusion[] = [
	{
		pattern: 'docs/architecture/**/*.svg',
		reason:
			'Rendered architecture diagrams. The scaffolder never reads them; the editable .drawio sources stay in the archive.'
	}
];

export interface TreeEntry {
	/** Git file mode (`100644`, `100755`, `120000` for symlinks, ...). */
	mode: string;
	path: string;
	/** Blob size in bytes. */
	size: number;
}

export interface ExcludedGroup {
	exclusion: ScaffoldSourceExclusion;
	entries: TreeEntry[];
}

export interface PackScaffoldSourceOptions {
	repoRoot: string;
	/** Output directory (absolute, or relative to the current working directory). */
	outDir: string;
	/** Release tag (`vX.Y.Z`). When omitted, `HEAD` is packed with the version from `package.json`. */
	tag?: string;
}

export interface PackScaffoldSourceResult {
	version: string;
	ref: string;
	commit: string;
	archiveName: string;
	archivePath: string;
	checksumPath: string;
	sha256: string;
	archiveBytes: number;
	/** Top-level directory inside the archive (without trailing slash). */
	prefix: string;
	excluded: ExcludedGroup[];
	includedFiles: number;
	includedSymlinks: number;
}

export interface ParsedPackArgs {
	tag?: string;
	outDir?: string;
	help: boolean;
}

const HELP_TEXT = `Usage: bun scripts/pack-scaffold-source.ts [--tag=vX.Y.Z] [--out-dir=<dir>]

Builds ${ARCHIVE_BASENAME}-vX.Y.Z-scaffold-source.tar.gz and its .sha256 file from the
committed tree (untracked and ignored files are never included), leaving out the paths in
SCAFFOLD_SOURCE_EXCLUSIONS (printed on every run).

Options:
  --tag=vX.Y.Z      Pack this tag. Its package.json version must equal the tag.
                    Default: pack HEAD, versioned from HEAD's package.json.
  --out-dir=<dir>   Output directory. Default: ${DEFAULT_OUT_DIR}/ under the repository root.
  -h, --help        Show this help.
`;

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function requireOptionValue(flag: string, value: string | undefined): string {
	if (!value || value.startsWith('-')) {
		throw new Error(`Missing value for ${flag}. Run with --help for usage.`);
	}
	return value;
}

export function parsePackArgs(argv: string[]): ParsedPackArgs {
	const parsed: ParsedPackArgs = { help: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--') continue;
		if (arg === '-h' || arg === '--help') {
			parsed.help = true;
		} else if (arg.startsWith('--tag=')) {
			parsed.tag = requireOptionValue('--tag', arg.slice('--tag='.length));
		} else if (arg === '--tag') {
			parsed.tag = requireOptionValue('--tag', argv[++i]);
		} else if (arg.startsWith('--out-dir=')) {
			parsed.outDir = requireOptionValue('--out-dir', arg.slice('--out-dir='.length));
		} else if (arg === '--out-dir') {
			parsed.outDir = requireOptionValue('--out-dir', argv[++i]);
		} else {
			throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
		}
	}
	return parsed;
}

export function scaffoldSourceArchiveName(version: string): string {
	return `${ARCHIVE_BASENAME}-v${version}-scaffold-source.tar.gz`;
}

function git(repoRoot: string, args: string[]): string {
	const proc = Bun.spawnSync(['git', '-C', repoRoot, ...args], { stdout: 'pipe', stderr: 'pipe' });
	if (proc.exitCode !== 0) {
		const stderr = new TextDecoder().decode(proc.stderr).trim();
		throw new Error(`git ${args.join(' ')} failed (exit ${proc.exitCode}): ${stderr}`);
	}
	return new TextDecoder().decode(proc.stdout);
}

/** Lists every blob and symlink committed at `ref` (no directories, no submodules). */
export function listTreeEntries(repoRoot: string, ref: string): TreeEntry[] {
	const out = git(repoRoot, ['ls-tree', '-r', '-z', '--long', '--full-tree', ref]);
	const entries: TreeEntry[] = [];
	for (const record of out.split('\0')) {
		if (!record) continue;
		const tab = record.indexOf('\t');
		const [mode, type, , size] = record.slice(0, tab).trim().split(/\s+/);
		if (type !== 'blob') continue;
		entries.push({ mode, path: record.slice(tab + 1), size: Number(size) });
	}
	return entries;
}

/** Groups the entries matched by each exclusion; throws when a pattern matches nothing. */
export function selectExcludedEntries(
	entries: readonly TreeEntry[],
	exclusions: readonly ScaffoldSourceExclusion[] = SCAFFOLD_SOURCE_EXCLUSIONS
): ExcludedGroup[] {
	return exclusions.map((exclusion) => {
		const glob = new Bun.Glob(exclusion.pattern);
		const matched = entries.filter((entry) => glob.match(entry.path));
		if (matched.length === 0) {
			throw new Error(
				`Exclusion pattern "${exclusion.pattern}" matches no committed file. Update SCAFFOLD_SOURCE_EXCLUSIONS in scripts/pack-scaffold-source.ts.`
			);
		}
		return { exclusion, entries: matched };
	});
}

function readPackageVersion(repoRoot: string, ref: string): string {
	const pkg = JSON.parse(git(repoRoot, ['show', `${ref}:package.json`])) as { version?: unknown };
	if (typeof pkg.version !== 'string' || !VERSION_RE.test(pkg.version)) {
		throw new Error(
			`package.json at ${ref} has no valid "version" (got ${JSON.stringify(pkg.version)}).`
		);
	}
	return pkg.version;
}

function resolveRefAndVersion(repoRoot: string, tag?: string): { ref: string; version: string } {
	if (tag === undefined) {
		return { ref: 'HEAD', version: readPackageVersion(repoRoot, 'HEAD') };
	}
	const tagVersion = tag.startsWith('v') ? tag.slice(1) : '';
	if (!VERSION_RE.test(tagVersion)) {
		throw new Error(`Invalid --tag "${tag}". Expected vMAJOR.MINOR.PATCH (for example v0.9.0).`);
	}
	const ref = `refs/tags/${tag}`;
	const found = Bun.spawnSync(['git', '-C', repoRoot, 'rev-parse', '--verify', '--quiet', ref], {
		stdout: 'ignore',
		stderr: 'ignore'
	});
	if (found.exitCode !== 0) {
		throw new Error(`Tag ${tag} not found in ${repoRoot} (fetch tags first).`);
	}
	const version = readPackageVersion(repoRoot, ref);
	if (version !== tagVersion) {
		throw new Error(
			`Tag ${tag} does not match package.json version "${version}" at that tag (see "Lockstep Manifest Versions" in AGENTS.md).`
		);
	}
	return { ref, version };
}

export function packScaffoldSource(options: PackScaffoldSourceOptions): PackScaffoldSourceResult {
	const repoRoot = resolve(options.repoRoot);
	const { ref, version } = resolveRefAndVersion(repoRoot, options.tag);
	const commit = git(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();

	const entries = listTreeEntries(repoRoot, commit);
	const excluded = selectExcludedEntries(entries);
	const excludedPaths = new Set(excluded.flatMap((group) => group.entries.map((e) => e.path)));
	const included = entries.filter((entry) => !excludedPaths.has(entry.path));

	const outDir = resolve(options.outDir);
	mkdirSync(outDir, { recursive: true });
	const archiveName = scaffoldSourceArchiveName(version);
	const archivePath = join(outDir, archiveName);
	const checksumPath = `${archivePath}.sha256`;
	const prefix = archiveName.replace(/\.tar\.gz$/, '');

	git(repoRoot, [
		'archive',
		'--format=tar.gz',
		`--prefix=${prefix}/`,
		'-o',
		archivePath,
		commit,
		'--',
		'.',
		...[...excludedPaths].sort().map((path) => `:(exclude,literal)${path}`)
	]);

	const sha256 = new Bun.CryptoHasher('sha256').update(readFileSync(archivePath)).digest('hex');
	writeFileSync(checksumPath, `${sha256}  ${archiveName}\n`, 'utf8');

	return {
		version,
		ref,
		commit,
		archiveName,
		archivePath,
		checksumPath,
		sha256,
		archiveBytes: statSync(archivePath).size,
		prefix,
		excluded,
		includedFiles: included.length,
		includedSymlinks: included.filter((entry) => entry.mode === '120000').length
	};
}

function formatBytes(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${bytes} B`;
}

function main(): void {
	const parsed = parsePackArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(HELP_TEXT);
		return;
	}

	const repoRoot = resolve(import.meta.dir, '..');
	const outDir = parsed.outDir ? resolve(parsed.outDir) : join(repoRoot, DEFAULT_OUT_DIR);
	const result = packScaffoldSource({ repoRoot, outDir, tag: parsed.tag });

	const excludedCount = result.excluded.reduce((n, group) => n + group.entries.length, 0);
	const excludedBytes = result.excluded.reduce(
		(n, group) => n + group.entries.reduce((m, entry) => m + entry.size, 0),
		0
	);
	const display = (path: string) => relative(process.cwd(), path) || basename(path);

	console.log(
		`Scaffold source archive v${result.version} (${result.ref}, commit ${result.commit.slice(0, 12)})`
	);
	console.log(
		`\nExcluded paths (${excludedCount} files, ${formatBytes(excludedBytes)} uncompressed):`
	);
	for (const group of result.excluded) {
		console.log(`  ${group.exclusion.pattern} — ${group.exclusion.reason}`);
		for (const entry of group.entries) {
			console.log(`    ${entry.path} (${formatBytes(entry.size)})`);
		}
	}
	console.log(
		`\nIncluded: ${result.includedFiles} files (${result.includedSymlinks} symlinks) under ${result.prefix}/`
	);
	console.log(`Wrote ${display(result.archivePath)} (${formatBytes(result.archiveBytes)})`);
	console.log(`Wrote ${display(result.checksumPath)}`);
	console.log(`sha256 ${result.sha256}`);
}

if (import.meta.main) {
	try {
		main();
	} catch (err: unknown) {
		console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}
