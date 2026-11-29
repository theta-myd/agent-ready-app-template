@AGENTS.md

# Claude Code Workspace Rules

- **Agent skills:** Claude Code auto-discovers skills only under `.claude/skills/`. Before UI or Svelte work in `apps/web/`, read the bundled skills under `apps/web/.agents/skills/` (`shadcn-svelte`, `svelte-code-writer`, `svelte-core-bestpractices`) directly.
- **Response vs. Repository Language:** Reply to the user in the language of their prompt (e.g., Japanese), while authoring repository files in English and keeping `docs/ja/` mirrors synchronized per [AGENTS.md](./AGENTS.md).
- **Commit Attribution:** When committing work co-authored with Claude Code, keep the `Co-Authored-By: Claude <noreply@anthropic.com>` trailer (with the model name Claude Code provides) after a blank line.
- **Pull Request Attribution:** When creating or updating a Pull Request with Claude Code, include `Generated with [Claude Code](https://claude.com/claude-code)` in the PR description.
