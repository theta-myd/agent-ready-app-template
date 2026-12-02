@[Shared Repository Rules](./AGENTS.md)

# Antigravity / Gemini Workspace Rules

- **Diagrams (`docs/architecture/`):** When creating or updating `.drawio` / `.drawio.svg` diagrams (`gcp/`, `aws/`, `azure/`, and `desktop-local/`), use the installed `drawio` skill (`find-shapes.js` via `bun` for official `gcp2`, `aws4`, and `azure2` icons, inline `data:image/svg+xml` data URI embedding for external icons so GitHub renders SVGs offline, XML repair pass, and `draw.io` Desktop CLI `-x -f svg -e` export so embedded XML stays editable) and visually inspect the rendered output. See [docs/architecture/TOOLING.md](./docs/architecture/TOOLING.md) for the shared diagram and cloud MCP setup.
- **App-scoped rules:** When working inside `apps/web/` or `apps/desktop-local/`, also follow the app-specific instructions in `apps/web/GEMINI.md` and `apps/desktop-local/GEMINI.md`.
- **Google Cloud:** Use the `google-cloud-developer` plugin (`finding-google-skills`, `retrieving-developer-knowledge`, `gcloud`) to ground GCP architecture and Terraform decisions against current official documentation.
- **AWS:** Use the official AWS MCP Server (`aws-mcp` via `mcp-proxy-for-aws`) to ground AWS architecture, regional availability, and AWS CDK decisions against current official documentation.
- **Microsoft Azure:** Use the official Azure MCP servers (`microsoft-learn`, `bicep-mcp`, `azure-mcp`) to ground Azure architecture, WAF, AVM module, and Bicep decisions against current official documentation.
- **Response vs. Repository Language:** Reply to the user in the language of their prompt (e.g., Japanese), while authoring repository files in English and keeping `docs/ja/` mirrors synchronized per [AGENTS.md](./AGENTS.md).
- **Commit Attribution:** When committing work co-authored with Gemini (Antigravity), always include a blank line followed by the trailer `Co-authored-by: Gemini <176961590+gemini-code-assist[bot]@users.noreply.github.com>`.
- **Pull Request Attribution:** When creating or updating a Pull Request with Gemini (Antigravity), include `Generated with Gemini (Antigravity)` in the PR description.
