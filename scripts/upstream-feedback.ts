export const UPSTREAM_REPO = 'theta-mynd/agent-ready-app-template';
export const UPSTREAM_REPO_URL = `https://github.com/${UPSTREAM_REPO}`;
export const UPSTREAM_ISSUES_URL = `${UPSTREAM_REPO_URL}/issues`;

export const UPSTREAM_FEEDBACK_DOC_PATH = '.agents/upstream-template-feedback.md';
export const MANAGED_BLOCK_START = '<!-- BEGIN AGENT-READY-APP-TEMPLATE MANAGED -->';
export const MANAGED_BLOCK_END = '<!-- END AGENT-READY-APP-TEMPLATE MANAGED -->';

export function upstreamFeedbackDocContent(): string {
	return `# Upstream Template Feedback Rules (\`agent-ready-app-template\`)

This repository includes components derived from [\`${UPSTREAM_REPO}\`](${UPSTREAM_REPO_URL}).

When working in this repository, if you discover a **template-originated defect**, report it upstream as a GitHub Issue so future projects and agents benefit from the fix.

## What to Report Upstream

Report issues that originate from the template itself, such as:
- Bugs in scaffolded BFF, Rust API, Tauri desktop wrapper, Terraform IaC, Docker/Compose, or CI workflows
- Broken links, typos, outdated instructions, or inaccurate documentation from the template
- Issues in \`bun run init\` or \`bunx github:${UPSTREAM_REPO}\` scaffolding behavior

Do **not** report bugs caused by project-specific features or custom modifications made only in this downstream repository.

## Mandatory Safety Guardrails

1. **Require explicit human approval before filing:**
   - Never run \`gh issue create\` or submit an Issue to the public upstream repository automatically.
   - Draft the proposed Issue title and body first, present it to the user, and only file it after explicit confirmation.
2. **Sanitize all downstream / private information:**
   - This repository may be private or contain proprietary / customer information.
   - Strip all secrets, credentials, internal hostnames/domains, project/customer names, and proprietary business logic before proposing an Issue.
   - Reduce code snippets and reproduction steps to minimal, template-only examples.
3. **Check for duplicates first:**
   - Search existing issues at ${UPSTREAM_ISSUES_URL} before proposing a new one.

## Recommended Issue Template

When drafting an upstream Issue for \`${UPSTREAM_REPO}\`, include:

- **Summary:** Concise description of the bug, typo, or broken behavior
- **Template Context:** Component (\`web-app\` / \`desktop\` / \`infra\` / \`cli\` / \`docs\`), architecture variant (\`light\` / \`standard\`), and cloud (\`gcp\`)
- **Location:** File path(s) relative to the template repository
- **Observed vs. Expected Behavior:** What happened and what should happen instead
- **Minimal Reproduction / Suggested Fix:** Sanitized steps or proposed fix (if known)
`;
}

export function managedAgentsSection(): string {
	return `${MANAGED_BLOCK_START}
## Upstream Template Feedback (\`agent-ready-app-template\`)

This repository includes components derived from [\`${UPSTREAM_REPO}\`](${UPSTREAM_REPO_URL}).
If you find a template-originated bug, typo, broken link, or IaC/CLI issue while working in this repository, follow [${UPSTREAM_FEEDBACK_DOC_PATH}](./${UPSTREAM_FEEDBACK_DOC_PATH}) to draft and (with explicit user approval) report an upstream GitHub Issue.
${MANAGED_BLOCK_END}`;
}

export function upsertManagedAgentsSection(existingContent: string | null): string {
	const block = managedAgentsSection();

	if (existingContent === null || existingContent.trim().length === 0) {
		return `# Agent Guidelines\n\n${block}\n`;
	}

	const startIdx = existingContent.indexOf(MANAGED_BLOCK_START);
	const endIdx = existingContent.indexOf(MANAGED_BLOCK_END);

	if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
		const before = existingContent.slice(0, startIdx);
		const after = existingContent.slice(endIdx + MANAGED_BLOCK_END.length);
		const combined = `${before}${block}${after}`;
		return combined.endsWith('\n') ? combined : `${combined}\n`;
	}

	const trimmedEnd = existingContent.replace(/\s+$/, '');
	return `${trimmedEnd}\n\n${block}\n`;
}
