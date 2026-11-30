#!/usr/bin/env bun
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
	type ArchitectureVariant,
	type CloudProvider,
	runInit,
	validateAppName,
	validateCloud,
	validateVariant
} from './init.ts';
import { UPSTREAM_FEEDBACK_SKILL_PATH, upsertManagedAgentsSection } from './upstream-feedback.ts';

export type ScaffoldTarget = 'web' | 'desktop' | 'both';

export interface ScaffoldOptions {
	target: ScaffoldTarget;
	variant: ArchitectureVariant;
	cloud: CloudProvider;
	name?: string;
	keepApi: boolean;
	withCi: boolean;
	withDocs: boolean;
	force: boolean;
	dryRun: boolean;
	yes: boolean;
	destDir: string;
	templateRoot: string;
}

export interface ParsedScaffoldArgs {
	target?: string;
	variant?: string;
	cloud?: string;
	name?: string;
	dir?: string;
	keepApi: boolean;
	withCi: boolean;
	withDocs: boolean;
	force: boolean;
	dryRun: boolean;
	yes: boolean;
	help: boolean;
}

export interface PlannedCopyAction {
	kind: 'create' | 'overwrite' | 'update' | 'skip';
	relPath: string;
	srcPath?: string;
	content?: string;
	detail?: string;
	destPath: string;
}

export interface ScaffoldResult {
	actions: PlannedCopyAction[];
	created: number;
	updated: number;
	overwritten: number;
	skipped: number;
}

const VALID_TARGETS: readonly ScaffoldTarget[] = ['web', 'desktop', 'both'];

const EXCLUDED_SEGMENTS = new Set([
	'.git',
	'.worktrees',
	'node_modules',
	'.svelte-kit',
	'.lambda',
	'build',
	'dist',
	'.output',
	'target',
	'.terraform',
	'cdk.out',
	'test-reports',
	'test-results',
	'playwright-report',
	'.DS_Store'
]);

const HELP_TEXT = `Usage: bunx github:theta-mynd/agent-ready-app-template [options]

Scaffold selected components (web, desktop, or both) from agent-ready-app-template
into an existing or empty repository without overwriting existing files by default.
Always places .agents/skills/arat-feedback/SKILL.md and upserts a managed feedback
section in AGENTS.md (preserving existing AGENTS.md content).

Options:
  --target <web|desktop|both>      Components to scaffold (prompted interactively if omitted)
  --variant <light|standard>       Web architecture variant (required for web/both; prompted if omitted)
  --cloud <gcp|aws|azure>          Target cloud provider (default: gcp)
  --name <slug>                    Optional app slug (3-18 lowercase alphanumeric/hyphen chars, e.g. my-app)
  --dir <path>                     Destination directory (default: current working directory)
  --keep-api                       With --variant=light, keep apps/api/ and proto/ as reference examples
  --with-ci                        Also copy matching .github/workflows/*, .github/dependabot.yml, and .gitleaks.toml
  --with-docs                      Also copy full AGENTS.md, GEMINI.md, CLAUDE.md, and docs/
  --force                          Overwrite existing files instead of skipping conflicts
  --dry-run                        Preview planned file additions and conflicts without modifying anything
  -y, --yes                        Skip interactive confirmation prompt
  -h, --help                       Show this help message

Examples:
  bunx github:theta-mynd/agent-ready-app-template
  bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=gcp --name=my-app --dry-run
  bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=aws --name=my-app --with-ci --yes
  bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=azure --name=my-app --with-ci --yes
  bunx github:theta-mynd/agent-ready-app-template --target=desktop --name=my-app --yes
  bunx github:theta-mynd/agent-ready-app-template --target=both --variant=standard --cloud=azure --name=my-saas --with-ci --yes
`;

export function parseScaffoldArgs(argv: string[]): ParsedScaffoldArgs {
	const parsed: ParsedScaffoldArgs = {
		keepApi: false,
		withCi: false,
		withDocs: false,
		force: false,
		dryRun: false,
		yes: false,
		help: false
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--') continue;
		if (arg === '-h' || arg === '--help') {
			parsed.help = true;
		} else if (arg === '--dry-run') {
			parsed.dryRun = true;
		} else if (arg === '-y' || arg === '--yes') {
			parsed.yes = true;
		} else if (arg === '--keep-api') {
			parsed.keepApi = true;
		} else if (arg === '--with-ci') {
			parsed.withCi = true;
		} else if (arg === '--with-docs') {
			parsed.withDocs = true;
		} else if (arg === '--force') {
			parsed.force = true;
		} else if (arg.startsWith('--target=')) {
			parsed.target = arg.slice('--target='.length);
		} else if (arg === '--target') {
			parsed.target = argv[++i];
		} else if (arg.startsWith('--variant=')) {
			parsed.variant = arg.slice('--variant='.length);
		} else if (arg === '--variant') {
			parsed.variant = argv[++i];
		} else if (arg.startsWith('--cloud=')) {
			parsed.cloud = arg.slice('--cloud='.length);
		} else if (arg === '--cloud') {
			parsed.cloud = argv[++i];
		} else if (arg.startsWith('--name=')) {
			parsed.name = arg.slice('--name='.length);
		} else if (arg === '--name') {
			parsed.name = argv[++i];
		} else if (arg.startsWith('--dir=')) {
			parsed.dir = arg.slice('--dir='.length);
		} else if (arg === '--dir') {
			parsed.dir = argv[++i];
		} else {
			throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
		}
	}

	return parsed;
}

export function validateTarget(target: string | undefined): ScaffoldTarget {
	const normalized = target?.trim().toLowerCase();
	if (normalized && (VALID_TARGETS as readonly string[]).includes(normalized)) {
		return normalized as ScaffoldTarget;
	}
	throw new Error(
		`Invalid or missing --target "${target ?? ''}". Expected "web", "desktop", or "both".`
	);
}

function shouldIncludeTemplatePath(templateRoot: string, fullPath: string): boolean {
	const rel = relative(templateRoot, fullPath);
	if (!rel) return true;
	const parts = rel.split(/[\\/]/);

	for (const part of parts) {
		if (EXCLUDED_SEGMENTS.has(part)) return false;
	}

	const fileName = parts[parts.length - 1];
	if (fileName === '.terraform.lock.hcl') return false;
	if (fileName === '.env' || (fileName.startsWith('.env.') && fileName !== '.env.example')) {
		return false;
	}
	if (fileName.endsWith('.tfstate') || fileName.includes('.tfstate.')) return false;
	if (
		(fileName.endsWith('.tfvars') || fileName.endsWith('.tfvars.json')) &&
		!fileName.endsWith('.tfvars.example')
	) {
		return false;
	}
	if (rel.replace(/\\/g, '/').startsWith('apps/desktop/src-tauri/gen')) return false;

	return true;
}

function getStagingRootEntries(options: ScaffoldOptions): string[] {
	const entries = new Set<string>();

	if (options.target === 'desktop' || options.target === 'both') {
		entries.add('apps/desktop');
	}

	if (options.target === 'web' || options.target === 'both') {
		entries.add('apps/web');
		entries.add('apps/api');
		entries.add('infra');
		entries.add('compose.yaml');
		entries.add('.dockerignore');
		entries.add('docker');
		entries.add('proto');
		entries.add('buf.yaml');
		entries.add('buf.gen.yaml');
	}

	if (options.withCi) {
		entries.add('.github/workflows');
		entries.add('.github/dependabot.yml');
		entries.add('.gitleaks.toml');
	}

	if (options.withDocs) {
		entries.add('AGENTS.md');
		entries.add('GEMINI.md');
		entries.add('CLAUDE.md');
		entries.add('docs');
	}

	return [...entries];
}

function getSelectedOutputEntries(options: ScaffoldOptions): string[] {
	const entries = new Set<string>();

	// Mandatory upstream feedback Agent Skill
	entries.add(UPSTREAM_FEEDBACK_SKILL_PATH);

	if (options.target === 'desktop' || options.target === 'both') {
		entries.add('apps/desktop');
	}

	if (options.target === 'web' || options.target === 'both') {
		entries.add('apps/web');
		entries.add('infra');
		entries.add('compose.yaml');
		if (options.variant === 'standard') {
			entries.add('apps/api');
			entries.add('.dockerignore');
			entries.add('docker');
			entries.add('proto');
			entries.add('buf.yaml');
			entries.add('buf.gen.yaml');
		} else if (options.keepApi) {
			entries.add('apps/api');
			entries.add('.dockerignore');
			entries.add('proto');
			entries.add('buf.yaml');
			entries.add('buf.gen.yaml');
		}
	}

	if (options.withCi) {
		entries.add('.gitleaks.toml');
		entries.add('.github/dependabot.yml');
		entries.add('.github/workflows/secret-scan.yml');
		if (options.target === 'desktop' || options.target === 'both') {
			entries.add('.github/workflows/desktop-ci.yml');
		}
		if (options.target === 'web' || options.target === 'both') {
			entries.add('.github/workflows/web-app-ci.yml');
			if (options.cloud === 'aws') {
				entries.add('.github/workflows/aws-cdk-ci.yml');
				if (options.variant === 'standard') {
					entries.add('.github/workflows/deploy-aws-standard.yml');
					entries.add('.github/workflows/rust-api-ci.yml');
				} else {
					entries.add('.github/workflows/deploy-aws-light.yml');
					if (options.keepApi) {
						entries.add('.github/workflows/rust-api-ci.yml');
					}
				}
			} else if (options.cloud === 'azure') {
				entries.add('.github/workflows/azure-bicep-ci.yml');
				if (options.variant === 'standard') {
					entries.add('.github/workflows/deploy-azure-standard.yml');
					entries.add('.github/workflows/rust-api-ci.yml');
				} else {
					entries.add('.github/workflows/deploy-azure-light.yml');
					if (options.keepApi) {
						entries.add('.github/workflows/rust-api-ci.yml');
					}
				}
			} else {
				entries.add('.github/workflows/terraform-validate.yml');
				if (options.variant === 'standard') {
					entries.add('.github/workflows/deploy-gcp-standard.yml');
					entries.add('.github/workflows/rust-api-ci.yml');
				} else {
					entries.add('.github/workflows/deploy-gcp.yml');
					if (options.keepApi) {
						entries.add('.github/workflows/rust-api-ci.yml');
					}
				}
			}
		}
	}

	if (options.withDocs) {
		// AGENTS.md is handled via managed section merging below
		entries.add('GEMINI.md');
		entries.add('CLAUDE.md');
		entries.add('docs');
	}

	return [...entries];
}

function collectFilesRecursively(baseDir: string, entryRelPath: string): string[] {
	const fullPath = join(baseDir, entryRelPath);
	if (!existsSync(fullPath)) return [];

	const st = statSync(fullPath);
	if (!st.isDirectory()) {
		return [entryRelPath.replace(/\\/g, '/')];
	}

	const files: string[] = [];
	const children = readdirSync(fullPath).sort();
	for (const child of children) {
		const childRel = join(entryRelPath, child);
		files.push(...collectFilesRecursively(baseDir, childRel));
	}
	return files;
}

function isDirectorySelected(relDir: string, selectedEntries: ReadonlySet<string>): boolean {
	for (const entry of selectedEntries) {
		if (relDir === entry || relDir.startsWith(`${entry}/`)) {
			return true;
		}
	}
	return false;
}

interface ParsedDependabotBlock {
	text: string;
	ecosystem: string | null;
	directory: string | null;
}

interface ParsedDependabotConfig {
	header: string;
	blocks: ParsedDependabotBlock[];
}

function parseDependabotConfig(content: string): ParsedDependabotConfig | null {
	const updatesMarker = /^updates:\s*$/m;
	const match = updatesMarker.exec(content);
	if (!match) {
		return null;
	}

	const headerEnd = match.index + match[0].length;
	const header = content.slice(0, headerEnd);
	const body = content.slice(headerEnd).replace(/^\r?\n/, '');
	if (!body.trim()) {
		return { header, blocks: [] };
	}

	const rawBlocks = body.split(/\r?\n(?=[ \t]*-\s+package-ecosystem:)/);
	const blocks: ParsedDependabotBlock[] = [];

	for (const rawBlock of rawBlocks) {
		const text = rawBlock.trimEnd();
		if (!text.trim()) continue;
		const ecoMatch = text.match(/^\s*-\s+package-ecosystem:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
		const dirMatch = text.match(/^\s*directory:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
		blocks.push({
			text,
			ecosystem: ecoMatch ? ecoMatch[1].trim() : null,
			directory: dirMatch ? dirMatch[1].trim() : null
		});
	}

	return { header, blocks };
}

function dependabotEntryKey(block: ParsedDependabotBlock): string | null {
	if (!block.ecosystem || !block.directory) {
		return null;
	}
	const normalizedDir = block.directory.startsWith('/') ? block.directory : `/${block.directory}`;
	return `${block.ecosystem.toLowerCase()}::${normalizedDir}`;
}

export function filterDependabotConfigForStaging(
	content: string,
	stagingDir: string,
	selectedEntries: ReadonlySet<string>
): string {
	const parsed = parseDependabotConfig(content);
	if (!parsed || parsed.blocks.length === 0) {
		return content;
	}

	const keptBlocks: string[] = [];

	for (const block of parsed.blocks) {
		if (!block.directory || block.directory === '/') {
			keptBlocks.push(block.text);
			continue;
		}
		const relDir = block.directory.replace(/^\/+/, '');
		if (isDirectorySelected(relDir, selectedEntries) && existsSync(join(stagingDir, relDir))) {
			keptBlocks.push(block.text);
		}
	}

	return `${parsed.header}\n${keptBlocks.join('\n\n')}\n`;
}

export function mergeDependabotConfigs(existing: string, incoming: string): string | null {
	const parsedExisting = parseDependabotConfig(existing);
	const parsedIncoming = parseDependabotConfig(incoming);
	if (!parsedExisting || !parsedIncoming) {
		return null;
	}

	const existingKeys = new Set<string>();
	for (const block of parsedExisting.blocks) {
		const key = dependabotEntryKey(block);
		if (key) {
			existingKeys.add(key);
		}
	}

	const missingBlocks: string[] = [];
	for (const block of parsedIncoming.blocks) {
		const key = dependabotEntryKey(block);
		if (!key || !existingKeys.has(key)) {
			missingBlocks.push(block.text);
			if (key) {
				existingKeys.add(key);
			}
		}
	}

	if (missingBlocks.length === 0) {
		return existing;
	}

	const trimmedExisting = existing.replace(/\s+$/, '');
	return `${trimmedExisting}\n\n${missingBlocks.join('\n\n')}\n`;
}

function createPreparedStagingTree(options: ScaffoldOptions): string {
	const templateRoot = realpathSync(resolve(options.templateRoot));
	const stagingDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-ready-app-scaffold-')));

	try {
		for (const rel of getStagingRootEntries(options)) {
			const src = join(templateRoot, rel);
			if (!existsSync(src)) continue;
			const dest = join(stagingDir, rel);
			mkdirSync(dirname(dest), { recursive: true });
			cpSync(src, dest, {
				recursive: true,
				filter: (p) => shouldIncludeTemplatePath(templateRoot, p)
			});
		}

		runInit({
			variant: options.variant,
			cloud: options.cloud,
			name: options.name,
			keepApi: options.variant === 'light' ? options.keepApi : false,
			dryRun: false,
			yes: true,
			rootDir: stagingDir
		});

		if (options.withCi) {
			const dependabotPath = join(stagingDir, '.github/dependabot.yml');
			if (existsSync(dependabotPath)) {
				const raw = readFileSync(dependabotPath, 'utf8');
				const selected = new Set(getSelectedOutputEntries(options));
				writeFileSync(
					dependabotPath,
					filterDependabotConfigForStaging(raw, stagingDir, selected),
					'utf8'
				);
			}
		}

		return stagingDir;
	} catch (err) {
		rmSync(stagingDir, { recursive: true, force: true });
		throw err;
	}
}

function assertSafeDestination(templateRoot: string, destDir: string): void {
	const resolvedTemplate = realpathSync(resolve(templateRoot));
	const resolvedDest = existsSync(destDir) ? realpathSync(resolve(destDir)) : resolve(destDir);
	if (resolvedDest === resolvedTemplate) {
		throw new Error(
			'Destination directory points to the template repository itself. Run this CLI from another directory (or pass --dir <path>), or use `bun run init` for in-place initialization.'
		);
	}
}

function planManagedAgentsAction(
	stagingDir: string,
	destRoot: string,
	options: ScaffoldOptions
): PlannedCopyAction | null {
	const relPath = 'AGENTS.md';
	const destPath = join(destRoot, relPath);
	const stagedAgentsPath = join(stagingDir, relPath);
	const destExists = existsSync(destPath);

	if (!destExists) {
		const content =
			options.withDocs && existsSync(stagedAgentsPath)
				? readFileSync(stagedAgentsPath, 'utf8')
				: upsertManagedAgentsSection(null);
		return {
			kind: 'create',
			relPath,
			content,
			detail: 'managed upstream template feedback section',
			destPath
		};
	}

	if (options.withDocs && options.force && existsSync(stagedAgentsPath)) {
		return {
			kind: 'overwrite',
			relPath,
			content: readFileSync(stagedAgentsPath, 'utf8'),
			destPath
		};
	}

	const existing = readFileSync(destPath, 'utf8');
	const updated = upsertManagedAgentsSection(existing);
	if (updated === existing) {
		return null;
	}

	return {
		kind: 'update',
		relPath,
		content: updated,
		detail: 'upsert managed upstream template feedback section',
		destPath
	};
}

function planDependabotAction(
	stagingDir: string,
	destRoot: string,
	options: ScaffoldOptions
): PlannedCopyAction | null {
	if (!options.withCi) {
		return null;
	}

	const relPath = '.github/dependabot.yml';
	const stagedPath = join(stagingDir, relPath);
	if (!existsSync(stagedPath)) {
		return null;
	}

	const destPath = join(destRoot, relPath);
	const stagedContent = readFileSync(stagedPath, 'utf8');

	if (!existsSync(destPath)) {
		return {
			kind: 'create',
			relPath,
			content: stagedContent,
			destPath
		};
	}

	if (options.force) {
		return {
			kind: 'overwrite',
			relPath,
			content: stagedContent,
			destPath
		};
	}

	const existing = readFileSync(destPath, 'utf8');
	const merged = mergeDependabotConfigs(existing, stagedContent);
	if (merged === null) {
		return {
			kind: 'skip',
			relPath,
			srcPath: stagedPath,
			destPath
		};
	}
	if (merged === existing) {
		return null;
	}

	return {
		kind: 'update',
		relPath,
		content: merged,
		detail: 'merge missing Dependabot update entries',
		destPath
	};
}

function planScaffoldFromStaging(stagingDir: string, options: ScaffoldOptions): PlannedCopyAction[] {
	const destRoot = resolve(options.destDir);
	const selectedEntries = getSelectedOutputEntries(options);
	const relFiles = new Set<string>();

	for (const entry of selectedEntries) {
		for (const file of collectFilesRecursively(stagingDir, entry)) {
			if (file === '.github/dependabot.yml') continue;
			relFiles.add(file);
		}
	}

	const actions: PlannedCopyAction[] = [];
	for (const relPath of [...relFiles].sort()) {
		const srcPath = join(stagingDir, relPath);
		const destPath = join(destRoot, relPath);
		const alreadyExists = existsSync(destPath);
		const kind: PlannedCopyAction['kind'] = !alreadyExists
			? 'create'
			: options.force
				? 'overwrite'
				: 'skip';
		actions.push({ kind, relPath, srcPath, destPath });
	}

	const dependabotAction = planDependabotAction(stagingDir, destRoot, options);
	if (dependabotAction) {
		actions.push(dependabotAction);
	}

	const agentsAction = planManagedAgentsAction(stagingDir, destRoot, options);
	if (agentsAction) {
		actions.push(agentsAction);
	}

	return actions;
}

function applyCopyActions(actions: PlannedCopyAction[]): ScaffoldResult {
	let created = 0;
	let updated = 0;
	let overwritten = 0;
	let skipped = 0;

	for (const action of actions) {
		if (action.kind === 'skip') {
			skipped += 1;
			continue;
		}
		mkdirSync(dirname(action.destPath), { recursive: true });
		if (action.content !== undefined) {
			writeFileSync(action.destPath, action.content, 'utf8');
		} else if (action.srcPath !== undefined) {
			cpSync(action.srcPath, action.destPath, { force: true });
		}

		if (action.kind === 'create') {
			created += 1;
		} else if (action.kind === 'update') {
			updated += 1;
		} else {
			overwritten += 1;
		}
	}

	return { actions, created, updated, overwritten, skipped };
}

function summarizeActions(actions: PlannedCopyAction[]): ScaffoldResult {
	let created = 0;
	let updated = 0;
	let overwritten = 0;
	let skipped = 0;
	for (const action of actions) {
		if (action.kind === 'create') created += 1;
		else if (action.kind === 'update') updated += 1;
		else if (action.kind === 'overwrite') overwritten += 1;
		else skipped += 1;
	}
	return { actions, created, updated, overwritten, skipped };
}

export function runScaffold(options: ScaffoldOptions): ScaffoldResult {
	assertSafeDestination(options.templateRoot, options.destDir);
	const stagingDir = createPreparedStagingTree(options);

	try {
		const actions = planScaffoldFromStaging(stagingDir, options);
		if (options.dryRun) {
			return summarizeActions(actions);
		}
		return applyCopyActions(actions);
	} finally {
		rmSync(stagingDir, { recursive: true, force: true });
	}
}

async function promptMissingScaffoldOptions(
	parsed: ParsedScaffoldArgs,
	templateRoot: string
): Promise<ScaffoldOptions> {
	const isInteractive = Boolean(stdin.isTTY && stdout.isTTY);
	const destDir = resolve(parsed.dir ?? process.cwd());

	let targetStr = parsed.target;
	let variantStr = parsed.variant;
	let cloudStr = parsed.cloud;
	let nameStr = parsed.name;
	let keepApi = parsed.keepApi;
	let withCi = parsed.withCi;
	let withDocs = parsed.withDocs;

	const needsInteractivePrompt =
		!targetStr || (!variantStr && targetStr.trim().toLowerCase() !== 'desktop');

	if (needsInteractivePrompt) {
		if (!isInteractive) {
			if (!targetStr) {
				throw new Error(
					'Non-interactive shell requires --target=<web|desktop|both>. Run with --help for usage.'
				);
			}
			throw new Error(
				'Non-interactive shell requires --variant=<light|standard> when --target is web or both. Run with --help for usage.'
			);
		}

		const rl = createInterface({ input: stdin, output: stdout });
		try {
			console.log('\nagent-ready-app-template scaffold CLI\n');
			if (!targetStr) {
				console.log(
					'  1) web     - SvelteKit app (apps/web) + IaC (infra/) + Compose (+ apps/api for Standard)'
				);
				console.log('  2) desktop - Tauri v2 desktop wrapper only (apps/desktop)');
				console.log('  3) both    - Web + Tauri desktop wrapper\n');
				const targetAns = (await rl.question('Choose components to scaffold [web/desktop/both]: '))
					.trim()
					.toLowerCase();
				targetStr =
					targetAns === '1'
						? 'web'
						: targetAns === '2'
							? 'desktop'
							: targetAns === '3'
								? 'both'
								: targetAns;
			}

			const validatedTarget = validateTarget(targetStr);

			if (validatedTarget !== 'desktop' && !cloudStr) {
				console.log('\n  1) gcp   - Google Cloud (Terraform)');
				console.log('  2) aws   - Amazon Web Services (AWS CDK)');
				console.log('  3) azure - Microsoft Azure (Azure Bicep + AVM)\n');
				const cloudAns = (
					await rl.question('Choose cloud provider [gcp/aws/azure] (default: gcp): ')
				)
					.trim()
					.toLowerCase();
				cloudStr =
					cloudAns === '' || cloudAns === '1'
						? 'gcp'
						: cloudAns === '2'
							? 'aws'
							: cloudAns === '3'
								? 'azure'
								: cloudAns;
			}

			const chosenCloud = validateCloud(cloudStr);

			if (validatedTarget !== 'desktop' && !variantStr) {
				if (chosenCloud === 'aws') {
					console.log(
						'\n  1) light    - CloudFront + Lambda Web Functions + Aurora DSQL + Cognito (<$10/mo)'
					);
					console.log(
						'  2) standard - CloudFront VPC Origin + ECS Fargate (BFF & Rust API) + Aurora PostgreSQL 18 RLS\n'
					);
				} else if (chosenCloud === 'azure') {
					console.log(
						'\n  1) light    - Azure Container Apps (Consumption) + Cosmos DB Serverless + Entra ID (<$10/mo)'
					);
					console.log(
						'  2) standard - Container Apps (BFF & internal Rust API) + VNet + PostgreSQL 18 Flexible Server RLS\n'
					);
				} else {
					console.log('\n  1) light    - Single-container Cloud Run + Cloud Firestore (<$10/mo)');
					console.log('  2) standard - Cloud Run BFF + Rust Connect RPC API + PostgreSQL 18 RLS\n');
				}
				const varAns = (await rl.question('Choose architecture variant [light/standard]: '))
					.trim()
					.toLowerCase();
				variantStr = varAns === '1' ? 'light' : varAns === '2' ? 'standard' : varAns;
			}

			if (!nameStr) {
				const nameAns = (
					await rl.question(
						'App slug (optional, 3-18 lowercase chars, Enter to keep agent-ready-app): '
					)
				).trim();
				if (nameAns) nameStr = nameAns;
			}

			if (validatedTarget !== 'desktop' && variantStr === 'light' && !keepApi) {
				const keepAns = (
					await rl.question('Keep apps/api/ & proto/ as reference examples? [y/N]: ')
				)
					.trim()
					.toLowerCase();
				keepApi = keepAns === 'y' || keepAns === 'yes';
			}

			if (!withCi) {
				const ciAns = (
					await rl.question('Also copy GitHub Actions workflows (.github/workflows/)? [y/N]: ')
				)
					.trim()
					.toLowerCase();
				withCi = ciAns === 'y' || ciAns === 'yes';
			}

			if (!withDocs) {
				const docsAns = (
					await rl.question('Also copy full AGENTS.md, GEMINI.md, CLAUDE.md, and docs/? [y/N]: ')
				)
					.trim()
					.toLowerCase();
				withDocs = docsAns === 'y' || docsAns === 'yes';
			}
		} finally {
			rl.close();
		}
	}

	const target = validateTarget(targetStr);
	const variant: ArchitectureVariant =
		target === 'desktop' ? 'light' : validateVariant(variantStr);
	const cloud = validateCloud(cloudStr);
	const name = nameStr ? validateAppName(nameStr) : undefined;

	return {
		target,
		variant,
		cloud,
		name,
		keepApi: target !== 'desktop' && variant === 'light' ? keepApi : false,
		withCi,
		withDocs,
		force: parsed.force,
		dryRun: parsed.dryRun,
		yes: parsed.yes,
		destDir,
		templateRoot
	};
}

function groupPreviewLines(actions: PlannedCopyAction[]): string[] {
	const lines: string[] = [];
	const createDirs = new Map<string, number>();

	for (const action of actions) {
		if (action.kind === 'create') {
			const parts = action.relPath.split('/');
			const group =
				parts.length >= 3 && parts[0] === 'apps'
					? `apps/${parts[1]}/`
					: parts.length >= 2
						? `${parts[0]}/`
						: action.relPath;
			createDirs.set(group, (createDirs.get(group) ?? 0) + 1);
		}
	}

	for (const [top, count] of [...createDirs.entries()].sort()) {
		lines.push(
			top.endsWith('/')
				? `  [CREATE]    ${top} (${count} file${count === 1 ? '' : 's'})`
				: `  [CREATE]    ${top}`
		);
	}

	for (const action of actions) {
		if (action.kind === 'update') {
			lines.push(
				`  [UPDATE]    ${action.relPath}${action.detail ? ` (${action.detail})` : ''}`
			);
		} else if (action.kind === 'overwrite') {
			lines.push(`  [OVERWRITE] ${action.relPath}`);
		} else if (action.kind === 'skip') {
			lines.push(`  [SKIP]      ${action.relPath} (already exists; pass --force to overwrite)`);
		}
	}

	return lines;
}

async function main(): Promise<void> {
	const parsed = parseScaffoldArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(HELP_TEXT);
		return;
	}

	const templateRoot = resolve(import.meta.dir, '..');
	const options = await promptMissingScaffoldOptions(parsed, templateRoot);
	assertSafeDestination(options.templateRoot, options.destDir);

	const stagingDir = createPreparedStagingTree(options);
	try {
		const actions = planScaffoldFromStaging(stagingDir, options);
		const summary = summarizeActions(actions);

		const variantLabel = options.target === 'desktop' ? '' : `, variant="${options.variant}"`;
		const nameLabel = options.name ? `, name="${options.name}"` : '';
		const flags = [
			options.keepApi ? '--keep-api' : '',
			options.withCi ? '--with-ci' : '',
			options.withDocs ? '--with-docs' : '',
			options.force ? '--force' : '',
			options.dryRun ? '[DRY RUN]' : ''
		]
			.filter(Boolean)
			.join(' ');

		console.log(
			`\nScaffold plan: target="${options.target}"${variantLabel}, cloud="${options.cloud}"${nameLabel}${flags ? ` ${flags}` : ''}`
		);
		console.log(`Destination: ${options.destDir}\n`);

		for (const line of groupPreviewLines(actions)) {
			console.log(line);
		}

		console.log(
			`\nSummary: ${summary.created} to create, ${summary.updated} to update, ${summary.overwritten} to overwrite, ${summary.skipped} skipped (conflict).`
		);

		if (options.dryRun) {
			console.log('\nDry run complete. No files were modified.');
			return;
		}

		if (summary.created === 0 && summary.updated === 0 && summary.overwritten === 0) {
			console.log(
				'\nNothing to write (all target files already exist). Pass --force to overwrite.'
			);
			return;
		}

		if (!options.yes) {
			if (!stdin.isTTY || !stdout.isTTY) {
				throw new Error(
					'Refusing to write files in non-interactive mode without --yes (or --dry-run).'
				);
			}
			const rl = createInterface({ input: stdin, output: stdout });
			try {
				const confirm = (await rl.question('\nApply these changes? [y/N]: ')).trim().toLowerCase();
				if (confirm !== 'y' && confirm !== 'yes') {
					console.log('Aborted. No files were modified.');
					return;
				}
			} finally {
				rl.close();
			}
		}

		const result = applyCopyActions(actions);

		console.log(
			`\nScaffold complete! (${result.created} created, ${result.updated} updated, ${result.overwritten} overwritten, ${result.skipped} skipped)\n`
		);
		console.log('Next steps:');
		let step = 1;
		if (options.target === 'web' || options.target === 'both') {
			const localDatastoreLabel =
				options.variant === 'standard'
					? 'PostgreSQL 18'
					: options.cloud === 'aws'
						? 'PostgreSQL 18 (local Aurora DSQL substitute)'
						: options.cloud === 'azure'
							? 'Azure Cosmos DB Linux vNext Emulator'
							: 'Firestore Emulator';
			console.log(`  ${step++}. Install & verify apps/web:`);
			console.log(
				'       cd apps/web && bun install && bun --bun run check && bun --bun run test:unit'
			);
			console.log(`  ${step++}. Start local ${localDatastoreLabel}:`);
			console.log('       docker compose up -d');
			console.log(
				`  ${step++}. Copy apps/web/.env.example to apps/web/.env and start ${options.variant === 'standard' ? 'the Rust API + SvelteKit dev server' : 'the SvelteKit dev server'}.`
			);
			if (options.cloud === 'aws') {
				console.log(`  ${step++}. Verify promoted AWS CDK infrastructure:`);
				console.log('       cd infra && bun install && bun run check && bun run test && bun run synth');
			} else if (options.cloud === 'azure') {
				console.log(`  ${step++}. Verify promoted Azure Bicep infrastructure:`);
				console.log('       az bicep build --file infra/main.bicep && az bicep lint --file infra/main.bicep');
			}
		}
		if (options.target === 'desktop' || options.target === 'both') {
			console.log(`  ${step++}. Install & run desktop (Tauri v2):`);
			console.log('       cd apps/desktop && bun install && bun run dev');
			if (options.target === 'desktop') {
				console.log(
					'       (Set APP_URL=https://... to point the wrapper at an existing web app.)'
				);
			}
		}
		if (result.skipped > 0) {
			console.log(
				`  ${step}. Review the ${result.skipped} skipped conflicting file(s) listed above (re-run with --force if you want to overwrite them).`
			);
		}
	} finally {
		rmSync(stagingDir, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	main().catch((err: unknown) => {
		console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	});
}
