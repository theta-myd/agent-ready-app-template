@AGENTS.md

# Claude Code Workspace Rules

- **Agent skills:** Claude Code auto-discovers skills under `.claude/skills/`. Relative symlinks in `apps/web/.claude/skills/` and `apps/desktop-local/.claude/skills/` (`shadcn-svelte`, `svelte-code-writer`, `svelte-core-bestpractices`) and scaffolded `.claude/skills/arat-feedback` point to the canonical `.agents/skills/` directories so Claude Code discovers the same skills automatically. On Windows checkouts with `core.symlinks=false` where git writes plain-text link stubs, read the canonical skills under `apps/web/.agents/skills/`, `apps/desktop-local/.agents/skills/` (and `.agents/skills/arat-feedback/SKILL.md` in scaffolded projects) directly. App-specific guardrails live in `apps/web/CLAUDE.md` and `apps/desktop-local/CLAUDE.md`.
- **Response vs. Repository Language:** Reply to the user in the language of their prompt (e.g., Japanese), while authoring repository files in English and keeping `docs/ja/` mirrors synchronized per [AGENTS.md](./AGENTS.md).
- **Commit Attribution:** When committing work co-authored with Claude Code, keep the `Co-Authored-By: Claude <noreply@anthropic.com>` trailer (with the model name Claude Code provides) after a blank line.
- **Pull Request Attribution:** When creating or updating a Pull Request with Claude Code, include `Generated with [Claude Code](https://claude.com/claude-code)` in the PR description.
