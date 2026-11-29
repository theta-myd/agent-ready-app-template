#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import {
	UPSTREAM_FEEDBACK_SKILL_NAME,
	UPSTREAM_FEEDBACK_SKILL_PATH,
	upstreamFeedbackSkillContent,
	upsertManagedAgentsSection
} from './upstream-feedback.ts';

export type ArchitectureVariant = 'light' | 'standard';
export type CloudProvider = 'gcp';

export interface InitOptions {
	variant: ArchitectureVariant;
	cloud: CloudProvider;
	name?: string;
	keepApi: boolean;
	dryRun: boolean;
	yes: boolean;
	rootDir: string;
}

export interface ParsedCliArgs {
	variant?: string;
	cloud?: string;
	name?: string;
	keepApi: boolean;
	dryRun: boolean;
	yes: boolean;
	help: boolean;
	rootDir?: string;
}

export interface PlannedAction {
	kind: 'delete' | 'write' | 'promote';
	path: string;
	detail: string;
	execute: () => void;
}

const APP_NAME_PATTERN = /^[a-z][a-z0-9-]{2,17}$/;
const SUPPORTED_CLOUDS: readonly CloudProvider[] = ['gcp'];

const HELP_TEXT = `Usage: bun run init -- [options]

Initialize this repository from agent-ready-app-template into a focused Light or Standard project.

Options:
  --variant <light|standard>  Target architecture variant (prompted interactively if omitted)
  --cloud <gcp>               Target cloud provider (default: gcp; AWS: #54, Azure: #55)
  --name <slug>               Optional app slug (3-18 lowercase alphanumeric/hyphen chars, e.g. my-app)
  --keep-api                  With --variant=light, keep apps/api/ and proto/ as reference examples
  --dry-run                   Preview planned file changes without modifying anything
  -y, --yes                   Skip interactive confirmation prompt
  --root <path>               Override repository root directory (primarily for testing)
  -h, --help                  Show this help message

Examples:
  bun run init
  bun run init -- --variant=standard --name=my-saas-app --dry-run
  bun run init -- --variant=standard --name=my-saas-app --yes
  bun run init -- --variant=light --name=my-lean-app --yes
  bun run init -- --variant=light --keep-api --yes
`;

export function parseCliArgs(argv: string[]): ParsedCliArgs {
	const parsed: ParsedCliArgs = {
		keepApi: false,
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
		} else if (arg.startsWith('--root=')) {
			parsed.rootDir = arg.slice('--root='.length);
		} else if (arg === '--root') {
			parsed.rootDir = argv[++i];
		} else {
			throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
		}
	}

	return parsed;
}

export function validateAppName(name: string): string {
	const trimmed = name.trim();
	if (!APP_NAME_PATTERN.test(trimmed)) {
		throw new Error(
			`Invalid --name "${name}". Use 3-18 characters matching ^[a-z][a-z0-9-]{2,17}$ (matches GCP Terraform service_name constraints).`
		);
	}
	return trimmed;
}

export function validateVariant(variant: string | undefined): ArchitectureVariant {
	const normalized = variant?.trim().toLowerCase();
	if (normalized === 'light' || normalized === 'standard') {
		return normalized;
	}
	throw new Error(
		`Invalid or missing --variant "${variant ?? ''}". Expected "light" or "standard".`
	);
}

export function validateCloud(cloud: string | undefined): CloudProvider {
	const normalized = (cloud ?? 'gcp').trim().toLowerCase();
	if ((SUPPORTED_CLOUDS as readonly string[]).includes(normalized)) {
		return normalized as CloudProvider;
	}
	throw new Error(
		`Unsupported --cloud "${cloud}". Currently supported: ${SUPPORTED_CLOUDS.join(', ')} (AWS is tracked in #54; Azure is tracked in #55).`
	);
}

function toDisplayName(slug: string): string {
	return slug
		.split('-')
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ');
}

function toSnakeCase(slug: string): string {
	return slug.replace(/-/g, '_');
}

function toScheme(slug: string): string {
	return slug.replace(/[^a-z0-9]/g, '');
}

function lightBackendTs(): string {
	return `import { getServerConfig, type ServerConfig } from './env.js';
import { lightBackend } from './light/index.js';
import type {
	ApiCaller,
	AuthSessionStore,
	BackendAdapter,
	BackendAuthMode,
	BackendHealthResponse,
	LightDatastoreStatus,
	TenantSummary
} from './types.js';

/**
 * Light architecture BFF backend entry point (generated by \`bun run init --variant=light\`).
 */
export function getBackendAdapter(_config: ServerConfig = getServerConfig()): BackendAdapter {
	return lightBackend;
}

export function getBackendAuthMode(config: ServerConfig = getServerConfig()): BackendAuthMode {
	return getBackendAdapter(config).authMode;
}

export function createAuthSessionStore(
	config: ServerConfig = getServerConfig()
): Promise<AuthSessionStore> {
	return getBackendAdapter(config).createAuthSessionStore(config);
}

export function getBackendHealth(config: ServerConfig = getServerConfig()): BackendHealthResponse {
	return getBackendAdapter(config).getHealth(config);
}

export function getLightDatastoreStatus(
	config: ServerConfig = getServerConfig()
): LightDatastoreStatus {
	return getBackendAdapter(config).getLightDatastoreStatus(config);
}

export function resolveOptionalActiveTenant(
	user: ApiCaller,
	preferredTenantId?: string | null,
	config: ServerConfig = getServerConfig()
): Promise<TenantSummary | null> {
	return getBackendAdapter(config).resolveOptionalActiveTenant(user, preferredTenantId, config);
}

export function formatBackendError(
	err: unknown,
	config: ServerConfig = getServerConfig()
): string {
	return getBackendAdapter(config).formatError(err, config);
}
`;
}

function standardBackendTs(): string {
	return `import { getServerConfig, type ServerConfig } from './env.js';
import { standardBackend } from './standard/index.js';
import type {
	ApiCaller,
	AuthSessionStore,
	BackendAdapter,
	BackendAuthMode,
	BackendHealthResponse,
	LightDatastoreStatus,
	TenantSummary
} from './types.js';

/**
 * Standard architecture BFF backend entry point (generated by \`bun run init --variant=standard\`).
 *
 * All business-domain operations go exclusively through \`./standard/api-client.ts\`
 * (Rust Connect RPC API -> PostgreSQL with RLS). Only Better Auth sessions touch the
 * PostgreSQL \`auth\` schema via \`./standard/auth-db.ts\`.
 */
export function getBackendAdapter(_config: ServerConfig = getServerConfig()): BackendAdapter {
	return standardBackend;
}

export function getBackendAuthMode(config: ServerConfig = getServerConfig()): BackendAuthMode {
	return getBackendAdapter(config).authMode;
}

export function createAuthSessionStore(
	config: ServerConfig = getServerConfig()
): Promise<AuthSessionStore> {
	return getBackendAdapter(config).createAuthSessionStore(config);
}

export function getBackendHealth(config: ServerConfig = getServerConfig()): BackendHealthResponse {
	return getBackendAdapter(config).getHealth(config);
}

export function getLightDatastoreStatus(
	config: ServerConfig = getServerConfig()
): LightDatastoreStatus {
	return getBackendAdapter(config).getLightDatastoreStatus(config);
}

export function resolveOptionalActiveTenant(
	user: ApiCaller,
	preferredTenantId?: string | null,
	config: ServerConfig = getServerConfig()
): Promise<TenantSummary | null> {
	return getBackendAdapter(config).resolveOptionalActiveTenant(user, preferredTenantId, config);
}

export function formatBackendError(
	err: unknown,
	config: ServerConfig = getServerConfig()
): string {
	return getBackendAdapter(config).formatError(err, config);
}
`;
}

function lightEnvExample(): string {
	return `# Public / App URLs
PUBLIC_APP_URL=http://localhost:5173

# Better Auth (Stateless JWE Cookie in production)
BETTER_AUTH_URL=http://localhost:5173
BETTER_AUTH_SECRET=CHANGE_ME_GENERATE_32_BYTE_RANDOM_SECRET

# Google OAuth 2.0
GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=CHANGE_ME_GOOGLE_CLIENT_SECRET

# Access Control (open | allowlist)
AUTH_ACCESS_MODE=allowlist
ALLOWED_EMAILS=
ALLOWED_DOMAINS=

# E2E Test Auth (keep false in production)
ENABLE_E2E_PASSWORD_AUTH=false
E2E_TEST_EMAIL=
E2E_TEST_PASSWORD=

# Architecture Variant
ARCHITECTURE_VARIANT=light

# Cloud Firestore (uses local emulator when FIRESTORE_EMULATOR_HOST is set)
GOOGLE_CLOUD_PROJECT=your-gcp-project-id
FIRESTORE_EMULATOR_HOST=localhost:8080
`;
}

function standardEnvExample(): string {
	return `# Public / App URLs
PUBLIC_APP_URL=http://localhost:5173

# Better Auth (PostgreSQL DB Session in auth schema)
BETTER_AUTH_URL=http://localhost:5173
BETTER_AUTH_SECRET=CHANGE_ME_GENERATE_32_BYTE_RANDOM_SECRET

# Google OAuth 2.0
GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=CHANGE_ME_GOOGLE_CLIENT_SECRET

# Access Control (open | allowlist)
AUTH_ACCESS_MODE=allowlist
ALLOWED_EMAILS=
ALLOWED_DOMAINS=

# E2E Test Auth (keep false in production)
ENABLE_E2E_PASSWORD_AUTH=false
E2E_TEST_EMAIL=
E2E_TEST_PASSWORD=

# Architecture Variant
ARCHITECTURE_VARIANT=standard

# Standard Architecture (Better Auth PG pool + internal Rust Connect RPC API)
# Local PostgreSQL from compose.yaml:
AUTH_DATABASE_URL=postgres://auth_user:CHANGE_ME_LOCAL_DEV_AUTH_PASSWORD@localhost:5432/app
API_BASE_URL=http://localhost:8081
API_AUDIENCE=
INTERNAL_API_JWT_SECRET=CHANGE_ME_GENERATE_32_BYTE_INTERNAL_JWT_SECRET
`;
}

function lightComposeYaml(): string {
	return `# Local development services (Light architecture — Firestore Emulator)
#
# macOS / Linux (Docker Compose):
#   docker compose up -d
#
# Windows (WSL Containers / \`wslc\` — standalone \`run\` until compose support lands):
#   wslc run -d --rm --name firestore-emulator -p 8080:8080 gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators gcloud emulators firestore start --host-port=0.0.0.0:8080

services:
  firestore-emulator:
    image: gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators
    ports:
      - "8080:8080"
    command:
      - gcloud
      - emulators
      - firestore
      - start
      - --host-port=0.0.0.0:8080
`;
}

function standardComposeYaml(): string {
	return `# Local development services (Standard architecture — PostgreSQL 18 with auth/app schemas & RLS roles)
#
# macOS / Linux (Docker Compose):
#   docker compose up -d
#   # Reset PostgreSQL volume (re-runs docker/postgres/initdb.d/*.sql):
#   docker compose down -v
#
# Windows (WSL Containers / \`wslc\` — standalone \`run\` until compose support lands):
#   wslc run -d --rm --name postgres -p 5432:5432 \\
#     -e POSTGRES_DB=app \\
#     -e POSTGRES_USER=migrator \\
#     -e POSTGRES_PASSWORD=local-dev-migrator-password \\
#     -v "$PWD/docker/postgres/initdb.d:/docker-entrypoint-initdb.d:ro" \\
#     postgres:18-alpine

services:
  postgres:
    image: postgres:18-alpine
    ports:
      - "5432:5432"
    environment:
      # Local development dummy credentials only — never use in production.
      POSTGRES_DB: app
      POSTGRES_USER: migrator
      POSTGRES_PASSWORD: local-dev-migrator-password
    volumes:
      # PostgreSQL 18+ official image stores PGDATA under /var/lib/postgresql/18/docker
      - postgres-data:/var/lib/postgresql
      - ./docker/postgres/initdb.d:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U migrator -d app"]
      interval: 5s
      timeout: 5s
      retries: 10

volumes:
  postgres-data:
`;
}

function singleTerraformValidateWorkflow(
	cloud: CloudProvider,
	variant: ArchitectureVariant
): string {
	const cloudLabel = cloud.toUpperCase();
	const variantLabel = variant === 'standard' ? 'Standard' : 'Light';
	return `name: Terraform Validate

on:
  push:
    branches: ["main"]
    paths:
      - "infra/**"
      - ".github/workflows/terraform-validate.yml"
  pull_request:
    paths:
      - "infra/**"
      - ".github/workflows/terraform-validate.yml"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  validate:
    name: Format & Validate (${cloudLabel} / ${variantLabel})
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: infra
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7

      - name: Setup Terraform
        uses: hashicorp/setup-terraform@v4

      - name: Terraform Format Check
        run: terraform fmt -check -recursive

      - name: Terraform Init (No Backend)
        run: terraform init -backend=false -input=false

      - name: Terraform Validate
        run: terraform validate -no-color
`;
}

function writeTextFile(filePath: string, content: string): void {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, 'utf8');
}

function updateJsonFile(filePath: string, mutator: (data: Record<string, unknown>) => void): void {
	const raw = readFileSync(filePath, 'utf8');
	const indent = raw.includes('\n\t') ? '\t' : 2;
	const parsed = JSON.parse(raw) as Record<string, unknown>;
	mutator(parsed);
	writeFileSync(filePath, `${JSON.stringify(parsed, null, indent)}\n`, 'utf8');
}

const KNOWN_CLOUD_DIRS = ['aws', 'azure', 'gcp'] as const;

function promoteInfraDirectory(
	infraRoot: string,
	selectedCloud: CloudProvider,
	selectedVariant: ArchitectureVariant
): void {
	const selectedDir = join(infraRoot, selectedCloud, selectedVariant);
	if (!existsSync(selectedDir)) {
		return;
	}

	const entries = readdirSync(selectedDir);
	for (const entry of entries) {
		if (entry === '.terraform' || entry === '.terraform.lock.hcl') {
			continue;
		}
		const src = join(selectedDir, entry);
		const dest = join(infraRoot, entry);
		const st = statSync(src);
		if (st.isDirectory()) {
			cpSync(src, dest, { recursive: true });
		} else {
			let content = readFileSync(src, 'utf8');
			if (entry === 'README.md') {
				content = content
					.replaceAll('../../../docs/', '../docs/')
					.replaceAll(`infra/${selectedCloud}/${selectedVariant}`, 'infra')
					.replaceAll(`infra/${selectedCloud}`, 'infra');
			}
			writeFileSync(dest, content, 'utf8');
		}
	}

	for (const cloudDir of KNOWN_CLOUD_DIRS) {
		const target = join(infraRoot, cloudDir);
		if (existsSync(target)) {
			rmSync(target, { recursive: true, force: true });
		}
	}
}

export function buildInitPlan(options: InitOptions): PlannedAction[] {
	const root = resolve(options.rootDir);
	const actions: PlannedAction[] = [];

	const addDelete = (relPath: string, detail: string) => {
		const fullPath = join(root, relPath);
		if (existsSync(fullPath)) {
			actions.push({
				kind: 'delete',
				path: relPath,
				detail,
				execute: () => rmSync(fullPath, { recursive: true, force: true })
			});
		}
	};

	const addWrite = (relPath: string, detail: string, execute: () => void) => {
		actions.push({ kind: 'write', path: relPath, detail, execute });
	};

	const appPkgPath = join(root, 'apps/web/package.json');
	const backendPath = join(root, 'apps/web/src/lib/server/backend.ts');
	const envPath = join(root, 'apps/web/src/lib/server/env.ts');
	const envExamplePath = join(root, 'apps/web/.env.example');
	const composePath = join(root, 'compose.yaml');
	const tfValidatePath = join(root, '.github/workflows/terraform-validate.yml');
	const dependabotPath = join(root, '.github/dependabot.yml');
	const infraRoot = join(root, 'infra');
	const selectedInfraSource = join(infraRoot, options.cloud, options.variant);

	if (options.variant === 'standard') {
		// 1. Prune Light-only BFF code & tests (no direct Firestore CRUD from BFF!)
		addDelete(
			'apps/web/src/lib/server/light',
			'Remove Light direct-datastore BFF adapter (Cloud Firestore CRUD)'
		);
		addDelete('apps/web/tests/server/light', 'Remove Light-only BFF unit tests');

		addWrite(
			'apps/web/src/lib/server/backend.ts',
			'Lock BFF backend entry point to Standard adapter only',
			() => writeTextFile(backendPath, standardBackendTs())
		);

		if (existsSync(envPath)) {
			addWrite(
				'apps/web/src/lib/server/env.ts',
				'Set DEFAULT_ARCHITECTURE_VARIANT to "standard"',
				() => {
					const src = readFileSync(envPath, 'utf8');
					const updated = src.replace(
						/export const DEFAULT_ARCHITECTURE_VARIANT: ArchitectureVariant = '(light|standard)';/,
						"export const DEFAULT_ARCHITECTURE_VARIANT: ArchitectureVariant = 'standard';"
					);
					writeFileSync(envPath, updated, 'utf8');
				}
			);
		}

		if (existsSync(appPkgPath)) {
			addWrite(
				'apps/web/package.json',
				'Remove @google-cloud/firestore dependency',
				() => {
					updateJsonFile(appPkgPath, (pkg) => {
						const deps = pkg.dependencies as Record<string, string> | undefined;
						if (deps) {
							delete deps['@google-cloud/firestore'];
						}
					});
				}
			);
		}

		addWrite(
			'apps/web/.env.example',
			'Write Standard-only environment variable template',
			() => writeTextFile(envExamplePath, standardEnvExample())
		);

		addWrite('compose.yaml', 'Switch default Compose stack to PostgreSQL 18 (Standard)', () =>
			writeTextFile(composePath, standardComposeYaml())
		);

		if (existsSync(selectedInfraSource)) {
			actions.push({
				kind: 'promote',
				path: 'infra',
				detail: `Promote infra/${options.cloud}/standard/ -> infra/ and remove provider subdirectories`,
				execute: () => promoteInfraDirectory(infraRoot, options.cloud, 'standard')
			});
		}

		addDelete('.github/workflows/deploy-gcp.yml', 'Remove Light-only GCP deploy workflow');

		const stdDeployPath = join(root, '.github/workflows/deploy-gcp-standard.yml');
		if (existsSync(stdDeployPath)) {
			addWrite(
				'.github/workflows/deploy-gcp-standard.yml',
				'Update promoted Terraform README path to infra/README.md',
				() => {
					const src = readFileSync(stdDeployPath, 'utf8');
					writeFileSync(
						stdDeployPath,
						src
							.replaceAll('infra/gcp/standard/README.md', 'infra/README.md')
							.replaceAll('infra/gcp/README.md', 'infra/README.md'),
						'utf8'
					);
				}
			);
		}

		addWrite(
			'.github/workflows/terraform-validate.yml',
			'Simplify Terraform CI workflow to validate infra',
			() => writeTextFile(tfValidatePath, singleTerraformValidateWorkflow(options.cloud, 'standard'))
		);
	} else {
		// Light variant
		addDelete(
			'apps/web/src/lib/server/standard',
			'Remove Standard BFF adapter (Connect RPC client, internal JWT, PG auth pool)'
		);
		addDelete('apps/web/src/lib/gen', 'Remove generated Connect RPC / Protobuf stubs');
		addDelete('apps/web/tests/server/standard', 'Remove Standard-only BFF unit tests');

		addWrite(
			'apps/web/src/lib/server/backend.ts',
			'Lock BFF backend entry point to Light adapter only',
			() => writeTextFile(backendPath, lightBackendTs())
		);

		if (existsSync(envPath)) {
			addWrite(
				'apps/web/src/lib/server/env.ts',
				'Ensure DEFAULT_ARCHITECTURE_VARIANT is "light"',
				() => {
					const src = readFileSync(envPath, 'utf8');
					const updated = src.replace(
						/export const DEFAULT_ARCHITECTURE_VARIANT: ArchitectureVariant = '(light|standard)';/,
						"export const DEFAULT_ARCHITECTURE_VARIANT: ArchitectureVariant = 'light';"
					);
					writeFileSync(envPath, updated, 'utf8');
				}
			);
		}

		if (existsSync(appPkgPath)) {
			addWrite(
				'apps/web/package.json',
				'Remove Standard-only packages (pg, @types/pg, @connectrpc/*, @bufbuild/*)',
				() => {
					updateJsonFile(appPkgPath, (pkg) => {
						const deps = pkg.dependencies as Record<string, string> | undefined;
						if (deps) {
							delete deps.pg;
							delete deps['@connectrpc/connect'];
							delete deps['@connectrpc/connect-web'];
							delete deps['@bufbuild/protobuf'];
						}
						const devDeps = pkg.devDependencies as Record<string, string> | undefined;
						if (devDeps) {
							delete devDeps['@types/pg'];
							delete devDeps['@bufbuild/protoc-gen-es'];
						}
					});
				}
			);
		}

		addWrite('apps/web/.env.example', 'Write Light-only environment variable template', () =>
			writeTextFile(envExamplePath, lightEnvExample())
		);

		addWrite('compose.yaml', 'Keep Firestore Emulator only in Compose stack', () =>
			writeTextFile(composePath, lightComposeYaml())
		);
		addDelete('docker', 'Remove PostgreSQL init scripts');

		if (!options.keepApi) {
			addDelete('apps/api', 'Remove Standard Rust Connect RPC API');
			addDelete('proto', 'Remove Protobuf definitions');
			addDelete('buf.yaml', 'Remove Buf workspace config');
			addDelete('buf.gen.yaml', 'Remove Buf codegen config');
			addDelete('.github/workflows/rust-api-ci.yml', 'Remove Rust API CI workflow');
		}

		if (existsSync(selectedInfraSource)) {
			actions.push({
				kind: 'promote',
				path: 'infra',
				detail: `Promote infra/${options.cloud}/light/ -> infra/ and remove provider subdirectories`,
				execute: () => promoteInfraDirectory(infraRoot, options.cloud, 'light')
			});
		}

		addDelete(
			'.github/workflows/deploy-gcp-standard.yml',
			'Remove Standard-only GCP deploy workflow'
		);

		const lightDeployPath = join(root, '.github/workflows/deploy-gcp.yml');
		if (existsSync(lightDeployPath)) {
			addWrite(
				'.github/workflows/deploy-gcp.yml',
				'Update promoted Terraform README path to infra/README.md',
				() => {
					const src = readFileSync(lightDeployPath, 'utf8');
					writeFileSync(
						lightDeployPath,
						src
							.replaceAll('infra/gcp/light/README.md', 'infra/README.md')
							.replaceAll('infra/gcp/README.md', 'infra/README.md'),
						'utf8'
					);
				}
			);
		}

		addWrite(
			'.github/workflows/terraform-validate.yml',
			'Simplify Terraform CI workflow to validate infra',
			() => writeTextFile(tfValidatePath, singleTerraformValidateWorkflow(options.cloud, 'light'))
		);
	}

	addDelete('.github/workflows/scripts-ci.yml', 'Remove template-repository scripts CI workflow');

	if (existsSync(dependabotPath)) {
		const keepApi = options.variant === 'standard' || options.keepApi;
		addWrite(
			'.github/dependabot.yml',
			'Simplify Dependabot config for promoted /infra directory',
			() => {
				const lines = [
					'version: 2',
					'updates:',
					'  - package-ecosystem: "github-actions"',
					'    directory: "/"',
					'    schedule:',
					'      interval: "weekly"',
					'',
					'  - package-ecosystem: "terraform"',
					'    directory: "/infra"',
					'    schedule:',
					'      interval: "weekly"',
					'',
					'  - package-ecosystem: "npm"',
					'    directory: "/apps/web"',
					'    schedule:',
					'      interval: "weekly"',
					'',
					'  - package-ecosystem: "npm"',
					'    directory: "/apps/desktop"',
					'    schedule:',
					'      interval: "weekly"',
					''
				];
				if (keepApi) {
					lines.push(
						'  - package-ecosystem: "cargo"',
						'    directory: "/apps/api"',
						'    schedule:',
						'      interval: "weekly"',
						''
					);
				}
				lines.push(
					'  - package-ecosystem: "cargo"',
					'    directory: "/apps/desktop/src-tauri"',
					'    schedule:',
					'      interval: "weekly"'
				);
				writeFileSync(dependabotPath, `${lines.join('\n')}\n`, 'utf8');
			}
		);
	}

	// Upstream feedback Agent Skill + managed AGENTS.md section
	const feedbackSkillFullPath = join(root, UPSTREAM_FEEDBACK_SKILL_PATH);
	addWrite(
		UPSTREAM_FEEDBACK_SKILL_PATH,
		`Add ${UPSTREAM_FEEDBACK_SKILL_NAME} Agent Skill for upstream template feedback`,
		() => writeTextFile(feedbackSkillFullPath, upstreamFeedbackSkillContent())
	);

	const agentsMdPath = join(root, 'AGENTS.md');
	addWrite(
		'AGENTS.md',
		'Add/update managed upstream template feedback section',
		() => {
			const existing = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, 'utf8') : null;
			writeTextFile(agentsMdPath, upsertManagedAgentsSection(existing));
		}
	);

	// Optional application rename (--name=<slug>)
	if (options.name) {
		const slug = options.name;
		const display = toDisplayName(slug);
		const snake = toSnakeCase(slug);
		const scheme = toScheme(slug);

		if (existsSync(appPkgPath)) {
			addWrite('apps/web/package.json', `Set package name to "${slug}"`, () => {
				updateJsonFile(appPkgPath, (pkg) => {
					pkg.name = slug;
				});
			});
		}

		const apiCargoPath = join(root, 'apps/api/Cargo.toml');
		const willKeepApi = options.variant === 'standard' || options.keepApi;
		if (willKeepApi && existsSync(apiCargoPath)) {
			addWrite('apps/api/Cargo.toml', `Set Rust API crate name to "${slug}-api"`, () => {
				const src = readFileSync(apiCargoPath, 'utf8');
				writeFileSync(
					apiCargoPath,
					src.replace(/^name = "agent-ready-app-api"/m, `name = "${slug}-api"`),
					'utf8'
				);
			});
		}

		const apiCargoLockPath = join(root, 'apps/api/Cargo.lock');
		if (willKeepApi && existsSync(apiCargoLockPath)) {
			addWrite('apps/api/Cargo.lock', `Sync Rust API lockfile package name to "${slug}-api"`, () => {
				const src = readFileSync(apiCargoLockPath, 'utf8');
				writeFileSync(
					apiCargoLockPath,
					src.replace(/^name = "agent-ready-app-api"/m, `name = "${slug}-api"`),
					'utf8'
				);
			});
		}

		const apiDockerfilePath = join(root, 'apps/api/Dockerfile');
		if (willKeepApi && existsSync(apiDockerfilePath)) {
			addWrite('apps/api/Dockerfile', `Update Rust API binary name to "${slug}-api"`, () => {
				const src = readFileSync(apiDockerfilePath, 'utf8');
				writeFileSync(
					apiDockerfilePath,
					src.replaceAll('agent-ready-app-api', `${slug}-api`),
					'utf8'
				);
			});
		}

		const desktopPkgPath = join(root, 'apps/desktop/package.json');
		if (existsSync(desktopPkgPath)) {
			addWrite('apps/desktop/package.json', `Set desktop package name to "${slug}-desktop"`, () => {
				updateJsonFile(desktopPkgPath, (pkg) => {
					pkg.name = `${slug}-desktop`;
				});
			});
		}

		const desktopCargoPath = join(root, 'apps/desktop/src-tauri/Cargo.toml');
		if (existsSync(desktopCargoPath)) {
			addWrite(
				'apps/desktop/src-tauri/Cargo.toml',
				`Update Tauri crate/lib names to "${slug}-desktop"`,
				() => {
					const src = readFileSync(desktopCargoPath, 'utf8');
					const updated = src
						.replace(/^name = "agent-ready-app-desktop"/m, `name = "${slug}-desktop"`)
						.replace(/^name = "agent_ready_app_desktop_lib"/m, `name = "${snake}_desktop_lib"`)
						.replace(
							/^description = "Tauri v2 desktop wrapper for agent-ready-app"/m,
							`description = "Tauri v2 desktop wrapper for ${slug}"`
						);
					writeFileSync(desktopCargoPath, updated, 'utf8');
				}
			);
		}

		const desktopCargoLockPath = join(root, 'apps/desktop/src-tauri/Cargo.lock');
		if (existsSync(desktopCargoLockPath)) {
			addWrite(
				'apps/desktop/src-tauri/Cargo.lock',
				`Sync Tauri lockfile package name to "${slug}-desktop"`,
				() => {
					const src = readFileSync(desktopCargoLockPath, 'utf8');
					writeFileSync(
						desktopCargoLockPath,
						src.replace(/^name = "agent-ready-app-desktop"/m, `name = "${slug}-desktop"`),
						'utf8'
					);
				}
			);
		}

		const desktopMainPath = join(root, 'apps/desktop/src-tauri/src/main.rs');
		if (existsSync(desktopMainPath)) {
			addWrite(
				'apps/desktop/src-tauri/src/main.rs',
				`Update Tauri entrypoint crate reference to "${snake}_desktop_lib"`,
				() => {
					const src = readFileSync(desktopMainPath, 'utf8');
					writeFileSync(
						desktopMainPath,
						src.replaceAll('agent_ready_app_desktop_lib', `${snake}_desktop_lib`),
						'utf8'
					);
				}
			);
		}

		const desktopConfigPath = join(root, 'apps/desktop/src-tauri/src/config.rs');
		if (existsSync(desktopConfigPath)) {
			addWrite(
				'apps/desktop/src-tauri/src/config.rs',
				`Set DEEP_LINK_SCHEME to "${scheme}"`,
				() => {
					const src = readFileSync(desktopConfigPath, 'utf8');
					writeFileSync(
						desktopConfigPath,
						src.replace(
							/pub const DEEP_LINK_SCHEME: &str = "agentreadyapp";/,
							`pub const DEEP_LINK_SCHEME: &str = "${scheme}";`
						),
						'utf8'
					);
				}
			);
		}

		const desktopDeepLinkPath = join(root, 'apps/desktop/src-tauri/src/deep_link.rs');
		if (existsSync(desktopDeepLinkPath)) {
			addWrite(
				'apps/desktop/src-tauri/src/deep_link.rs',
				`Update deep-link scheme references to "${scheme}://"`,
				() => {
					const src = readFileSync(desktopDeepLinkPath, 'utf8');
					writeFileSync(
						desktopDeepLinkPath,
						src.replaceAll('agentreadyapp://', `${scheme}://`),
						'utf8'
					);
				}
			);
		}

		const tauriConfPath = join(root, 'apps/desktop/src-tauri/tauri.conf.json');
		if (existsSync(tauriConfPath)) {
			addWrite(
				'apps/desktop/src-tauri/tauri.conf.json',
				`Update Tauri productName ("${display}"), identifier, and deep-link scheme ("${scheme}")`,
				() => {
					updateJsonFile(tauriConfPath, (conf) => {
						conf.productName = display;
						conf.identifier = `com.example.${slug}`;
						const plugins = conf.plugins as
							| { 'deep-link'?: { desktop?: { schemes?: string[] } } }
							| undefined;
						if (plugins?.['deep-link']?.desktop) {
							plugins['deep-link'].desktop.schemes = [scheme];
						}
					});
				}
			);
		}

		// Infra files (operate on promoted infra/)
		addWrite(
			'infra/terraform.tfvars.example',
			`Set default service_name to "${slug}"`,
			() => {
				const tfvarsPath = join(infraRoot, 'terraform.tfvars.example');
				if (existsSync(tfvarsPath)) {
					const src = readFileSync(tfvarsPath, 'utf8');
					writeFileSync(
						tfvarsPath,
						src.replace(/^service_name\s*=\s*"agent-ready-app"/m, `service_name = "${slug}"`),
						'utf8'
					);
				}
			}
		);

		addWrite('infra/variables.tf', `Set service_name default to "${slug}"`, () => {
			const varsPath = join(infraRoot, 'variables.tf');
			if (existsSync(varsPath)) {
				const src = readFileSync(varsPath, 'utf8');
				writeFileSync(
					varsPath,
					src.replace(/default\s*=\s*"agent-ready-app"/, `default     = "${slug}"`),
					'utf8'
				);
			}
		});

		const deployWorkflowRel =
			options.variant === 'standard'
				? '.github/workflows/deploy-gcp-standard.yml'
				: '.github/workflows/deploy-gcp.yml';
		const deployWorkflowPath = join(root, deployWorkflowRel);
		if (existsSync(deployWorkflowPath)) {
			addWrite(deployWorkflowRel, `Set fallback GCP_SERVICE_NAME to "${slug}"`, () => {
				const src = readFileSync(deployWorkflowPath, 'utf8');
				writeFileSync(deployWorkflowPath, src.replaceAll("'agent-ready-app'", `'${slug}'`), 'utf8');
			});
		}
	}

	return actions;
}

export function runInit(options: InitOptions): PlannedAction[] {
	const plan = buildInitPlan(options);
	if (!options.dryRun) {
		for (const action of plan) {
			action.execute();
		}
	}
	return plan;
}

async function promptMissingOptions(
	parsed: ParsedCliArgs,
	defaultRoot: string
): Promise<InitOptions> {
	const isInteractive = Boolean(stdin.isTTY && stdout.isTTY);
	const rootDir = resolve(parsed.rootDir ?? defaultRoot);

	let variantStr = parsed.variant;
	let nameStr = parsed.name;
	let keepApi = parsed.keepApi;

	if (!variantStr) {
		if (!isInteractive) {
			throw new Error(
				'Non-interactive shell requires --variant=light or --variant=standard. Run with --help for usage.'
			);
		}
		const rl = createInterface({ input: stdin, output: stdout });
		try {
			console.log('\nagent-ready-app-template initializer\n');
			console.log('  1) light    - Single-container Cloud Run + Cloud Firestore (<$10/mo)');
			console.log('  2) standard - Cloud Run BFF + Rust Connect RPC API + PostgreSQL 18 RLS\n');
			const answer = (await rl.question('Choose architecture variant [light/standard]: '))
				.trim()
				.toLowerCase();
			variantStr = answer === '1' ? 'light' : answer === '2' ? 'standard' : answer;

			if (!nameStr) {
				const nameAnswer = (
					await rl.question('App slug (optional, 3-18 lowercase chars, Enter to keep agent-ready-app): ')
				).trim();
				if (nameAnswer) {
					nameStr = nameAnswer;
				}
			}

			if (variantStr === 'light' && !keepApi) {
				const keepAnswer = (
					await rl.question('Keep apps/api/ & proto/ as reference examples? [y/N]: ')
				)
					.trim()
					.toLowerCase();
				keepApi = keepAnswer === 'y' || keepAnswer === 'yes';
			}
		} finally {
			rl.close();
		}
	}

	const variant = validateVariant(variantStr);
	const cloud = validateCloud(parsed.cloud);
	const name = nameStr ? validateAppName(nameStr) : undefined;

	return {
		variant,
		cloud,
		name,
		keepApi: variant === 'light' ? keepApi : false,
		dryRun: parsed.dryRun,
		yes: parsed.yes,
		rootDir
	};
}

async function main(): Promise<void> {
	const parsed = parseCliArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(HELP_TEXT);
		return;
	}

	const defaultRoot = resolve(import.meta.dir, '..');
	const options = await promptMissingOptions(parsed, defaultRoot);
	const plan = buildInitPlan(options);

	console.log(
		`\nPlan for variant="${options.variant}", cloud="${options.cloud}"${options.name ? `, name="${options.name}"` : ''}${options.keepApi ? ' (--keep-api)' : ''}${options.dryRun ? ' [DRY RUN]' : ''}:`
	);
	console.log(`Target root: ${relative(process.cwd(), options.rootDir) || '.'}\n`);

	for (const action of plan) {
		const tag =
			action.kind === 'delete' ? '[DELETE] ' : action.kind === 'promote' ? '[PROMOTE]' : '[WRITE]  ';
		console.log(`  ${tag} ${action.path} — ${action.detail}`);
	}

	if (options.dryRun) {
		console.log('\nDry run complete. No files were modified.');
		return;
	}

	if (!options.yes) {
		if (!stdin.isTTY || !stdout.isTTY) {
			throw new Error('Refusing to modify files in non-interactive mode without --yes (or --dry-run).');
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

	for (const action of plan) {
		action.execute();
	}

	console.log('\nInitialization complete!\n');
	console.log('Next steps:');
	console.log('  1. Sync lockfile & verify apps/web:');
	console.log('       cd apps/web && bun install && bun --bun run check && bun --bun run test:unit');
	if (options.variant === 'standard') {
		console.log('  2. Start local PostgreSQL 18:');
		console.log('       docker compose up -d');
		console.log('  3. Configure apps/web/.env and start the Rust API + SvelteKit dev server.');
	} else {
		console.log('  2. Start local Firestore Emulator:');
		console.log('       docker compose up -d');
		console.log('  3. Configure apps/web/.env and start the SvelteKit dev server.');
	}
}

if (import.meta.main) {
	main().catch((err: unknown) => {
		console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	});
}
