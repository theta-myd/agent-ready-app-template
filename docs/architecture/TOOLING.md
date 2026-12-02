> Language: **English** | [日本語](../ja/architecture/TOOLING.md)

# Architecture Design & Diagramming Tooling

This guide documents the **MCP servers**, **agent plugins/skills**, and **diagram CLI tools** used to design, validate, and maintain the **Google Cloud (`gcp/`)**, **AWS (`aws/`)**, **Microsoft Azure (`azure/`)**, and **Standalone Local Desktop (`desktop-local/`)** architectures and `.drawio` / `.drawio.svg` diagrams in this repository.

Using the same tooling ensures that future contributors and coding agents ground architectural decisions against live official cloud documentation and produce consistent, editable diagrams.

## Overview Matrix

| Scope | Component | Type | Primary Role |
| :--- | :--- | :--- | :--- |
| **Shared (Diagrams)** | **draw.io Desktop CLI** (`drawio`) | Local CLI | Export `.drawio` to editable `.drawio.svg` (`-e`), ELK layout (`--layout`), Mermaid conversion |
| **Shared (Diagrams)** | **`drawio` skill** (`jgraph/drawio-mcp`) | Agent Skill / Plugin | Official icon lookup (`gcp2`, `aws4`, `azure2` via `find-shapes.js`), XML authoring & repair workflow |
| **Shared (Diagrams)** | **Node.js 18+ or Bun** | Runtime | Execute `find-shapes.js`, XML repair scripts, and browser URL helpers |
| **Google Cloud (`gcp/`)** | **`google-cloud-developer`** (`google/skills`) | Agent Plugin + MCP | Bundles `developer-knowledge` MCP (`search_documents`, `get_documents`, `answer_query`) and GCP skills (`finding-google-skills`, `gcloud`, auth/onboarding) |
| **AWS (`aws/`)** | **AWS MCP Server** (`mcp-proxy-for-aws`) | Remote MCP (via `uvx`) | Official AWS documentation search, regional availability checks, AWS skills, and SigV4-authenticated AWS CLI execution |
| **Microsoft Azure (`azure/`)** | **`microsoft-learn`** | Remote HTTP MCP | Official Microsoft Learn docs & code sample search (zero local install) |
| **Microsoft Azure (`azure/`)** | **`bicep-mcp`** (`Azure.Bicep.McpServer`) | Local MCP (via `dnx`) | Azure resource schemas, Bicep best practices, AVM metadata, and Bicep build/format |
| **Microsoft Azure (`azure/`)** | **`azure-mcp`** (`@azure/mcp`) | Local MCP (via `npx`) | Azure Cloud Architect guidance (`cloudarchitect`) and Azure best practices (`get_azure_bestpractices`) |
| **Standalone Desktop (`desktop-local/`)** | Shared **`draw.io` CLI** + **`drawio` skill** only | Local CLI + Skill | Cloud-free single-binary Tauri v2 architecture; requires no cloud MCP servers |

---

## 1. Shared Diagramming Toolchain (`draw.io`)

All `.drawio` and `.drawio.svg` files under `docs/architecture/{gcp,aws,azure,desktop-local}/` are authored and exported with the **draw.io Desktop CLI** paired with the **`drawio` skill** from [`jgraph/drawio-mcp`](https://github.com/jgraph/drawio-mcp).

### 1.1 Install draw.io Desktop (CLI)

The desktop CLI is required to export `.drawio` XML into SVG/PNG/PDF with embedded editable XML (`-e` / `--embed-diagram`) and to run ELK auto-layouts (`--layout`).

- **macOS (Homebrew):**

  ```bash
  brew install --cask drawio
  drawio --version
  ```

  > **Note:** On macOS, invoke Homebrew's `drawio` wrapper or `/Applications/draw.io.app/Contents/MacOS/draw.io` directly. Copying or symlinking the inner binary elsewhere fails with `Unable to find helper app`.

- **Windows:**
  - Install from [draw.io Desktop Releases](https://github.com/jgraph/drawio-desktop/releases) (`.exe` installer).
  - Default binary path: `C:\Program Files\draw.io\draw.io.exe` (add the directory to `PATH` if desired).
  - From WSL2, invoke `"/mnt/c/Program Files/draw.io/draw.io.exe"`.

- **Linux:**
  - Install `.deb`, `.rpm`, or Snap from [draw.io Desktop Releases](https://github.com/jgraph/drawio-desktop/releases) (e.g., `sudo snap install drawio`).

### 1.2 Install the `drawio` Skill (`jgraph/drawio-mcp`)

The skill provides `scripts/find-shapes.js` (to look up official cloud stencil styles instead of guessing `mxgraph.*` names) and the XML authoring/repair/export workflow.

- **Antigravity:**

  ```bash
  agy plugin install https://github.com/jgraph/drawio-mcp/tree/main/plugins/antigravity
  ```

  *(Alternatively, place the standalone skill folder containing `SKILL.md` and `scripts/` under `~/.gemini/config/skills/drawio/`.)*

- **Claude Code:**

  ```bash
  /plugin marketplace add jgraph/drawio-mcp
  /plugin install drawio@drawio
  ```

- **Codex CLI / GitHub Copilot CLI:**

  ```bash
  # Codex CLI
  codex plugin marketplace add jgraph/drawio-mcp
  codex plugin add drawio@drawio

  # GitHub Copilot CLI
  copilot plugin marketplace add jgraph/drawio-mcp
  copilot plugin install drawio@drawio
  ```

- **Manual skill install (generic `.agents/skills/` layout):**

  ```bash
  SKILL_DIR=~/.agents/skills/drawio
  curl -fsSL --create-dirs \
    -o "$SKILL_DIR/SKILL.md" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/SKILL.md \
    -o "$SKILL_DIR/scripts/find-shapes.js" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/scripts/find-shapes.js \
    -o "$SKILL_DIR/scripts/mermaid-to-drawio.js" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/scripts/mermaid-to-drawio.js
  ```

### 1.3 Runtime & Optional Editor Extensions

- **Node.js 18+ or Bun (required):** Used to run `scripts/find-shapes.js` and the XML repair pass.
- **VS Code Draw.io Integration (`hediet.vscode-drawio`, optional):** Lets you open and visually adjust `.drawio` and `.drawio.svg` directly inside VS Code / Cursor.
- **`@drawio/mcp` MCP server (optional):** Clients that support inline chat diagram rendering (VS Code, Cursor, Claude Desktop) can add `npx -y @drawio/mcp`. For committing `.drawio` / `.drawio.svg` files to this repository, use the **skill + Desktop CLI** workflow below.

### 1.4 Standard Diagram Authoring & Export Workflow

Follow these steps when creating or updating any diagram under `docs/architecture/`:

1. **Look up official cloud icons (never guess `mxgraph.*` style names):**

   ```bash
   # GCP (gcp2), AWS (aws4), Azure (azure2)
   bun <skill-dir>/scripts/find-shapes.js "gcp2 cloud run" "gcp2 firestore"
   bun <skill-dir>/scripts/find-shapes.js "aws4 cloudfront" "aws4 lambda" "aws4 cognito"
   bun <skill-dir>/scripts/find-shapes.js "azure2 container apps" "azure2 cosmos db"
   ```

2. **Author `.drawio` XML and run the XML repair pass:**
   - Keep labels in English (per [AGENTS.md](../../AGENTS.md)).
   - Do not include XML comments (`<!-- ... -->`) in the `.drawio` file.
   - If an external icon URL is used, embed it inline as a `data:image/svg+xml` data URI so GitHub renders the exported SVG completely offline without CSP blocking.
   - Run the Node.js / Bun repair pass from `drawio` `SKILL.md` to catch unescaped `<`/`&` attributes or broken parent links.

3. **Export editable `.drawio.svg` with embedded XML:**

   ```bash
   drawio -x -f svg -e -b 10 \
     -o docs/architecture/<target>/<diagram>.drawio.svg \
     docs/architecture/<target>/<diagram>.drawio
   ```

4. **Visually inspect the rendered output** to confirm there are no overlapping labels, clipped text, unreadable dark/light contrast issues, or broken connectors.

---

## 2. Google Cloud (`gcp/`) Tooling

GCP architecture design and Terraform decisions are grounded using Google's official **`google-cloud-developer`** plugin ([`google/skills`](https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer)), which bundles curated GCP skills and the **Developer Knowledge MCP server** (`https://developerknowledge.googleapis.com/mcp`).

### 2.1 What It Provides

- **Developer Knowledge MCP server:** `search_documents`, `get_documents`, `answer_query` against official Google Cloud, Firebase, Android, Chrome, and Web documentation.
- **Bundled Skills & Routing Rules:**
  - `finding-google-skills`: On-demand discovery of product-specific skills (`google-cloud-waf-*`, `<product>-basics`, `cloud-logging-*`, etc.) from `google/skills`.
  - `retrieving-developer-knowledge`: Grounded official documentation retrieval.
  - `gcloud`: Safety-critical validation and guardrails for `gcloud` CLI commands.
  - `google-cloud-recipe-auth` / `google-cloud-recipe-onboarding`: IAM, ADC, and project setup guidance.

### 2.2 Installation

- **Antigravity:**
  Install via the Plugins Marketplace UI (`Customizations > Marketplace`) or CLI:

  ```bash
  agy plugin install google-cloud-developer
  ```

  Antigravity's plugin manifest configures `https://developerknowledge.googleapis.com/mcp` automatically using built-in `google_credentials` sign-in.

- **Claude Code:**

  ```bash
  claude plugin marketplace add google/skills
  claude plugin install google-cloud-developer@google-plugins
  ```

- **Codex CLI:**

  ```bash
  codex plugin marketplace add google/skills
  codex plugin add google-cloud-developer@google-plugins
  ```

- **Standalone Developer Knowledge MCP Setup (when not using built-in Google auth):**
  1. Enable the API in a Google Cloud project:

     ```bash
     gcloud services enable developerknowledge.googleapis.com --project=YOUR_PROJECT_ID
     ```

  2. Create an API key restricted to `developerknowledge.googleapis.com` in Google Cloud Console and export `DEVELOPERKNOWLEDGE_API_KEY`.
  3. Point your MCP client to `https://developerknowledge.googleapis.com/mcp` with header `X-Goog-Api-Key: $DEVELOPERKNOWLEDGE_API_KEY`.

### 2.3 Companion CLIs (`infra/gcp/`)

- **`gcloud` CLI** (`gcloud auth login` / `gcloud auth application-default login`)
- **Terraform** (`terraform fmt`, `terraform validate`)

---

## 3. AWS (`aws/`) Tooling

AWS architecture design, regional availability verification (e.g., `ap-northeast-1`), and live verification use the official managed **AWS MCP Server** (`https://aws-mcp.us-east-1.api.aws/mcp`) via **`mcp-proxy-for-aws`** with SigV4 authentication.

### 3.1 Prerequisites

1. **Install `uv` (provides `uvx`):**

   ```bash
   # macOS
   brew install uv

   # Linux / macOS installer
   curl -LsSf https://astral.sh/uv/install.sh | sh
   ```

2. **Install AWS CLI v2 and verify your profile:**

   ```bash
   aws sts get-caller-identity --profile <your-profile>
   ```

> **IAM Permissions Note:** Preview-era actions (`aws-mcp:InvokeMcp`, `aws-mcp:CallReadOnlyTool`, `aws-mcp:CallReadWriteTool`) have been deprecated and are no longer required. Requests execute under your profile's standard AWS service permissions. To enforce MCP-only access or audit boundaries in IAM policies/SCPs, use the global condition keys `aws:ViaAWSMCPService` or `aws:CalledViaAWSMCP`.

### 3.2 MCP Client Configuration

Add `aws-mcp` to your MCP client configuration (e.g., `~/.gemini/antigravity/mcp_config.json` / `~/.gemini/config/mcp_config.json`, Claude Desktop, or Cursor):

```json
{
  "mcpServers": {
    "aws-mcp": {
      "command": "/opt/homebrew/bin/uvx",
      "args": [
        "mcp-proxy-for-aws@latest",
        "https://aws-mcp.us-east-1.api.aws/mcp",
        "--profile",
        "<your-profile>",
        "--metadata",
        "AWS_REGION=ap-northeast-1"
      ]
    }
  }
}
```

- **GUI client `PATH` tip:** Specify the absolute path returned by `which uvx` (e.g., `/opt/homebrew/bin/uvx` on Apple Silicon macOS) so GUI-launched agents do not fail with `ENOENT`.
- **Multiple AWS profiles:** Replace `--profile <your-profile>` with `"env": { "AWS_MCP_PROXY_PROFILES": "dev staging prod-readonly" }` to allow switching across named profiles in `~/.aws/config`.

### 3.3 Key Tools Used During Architecture Design

- `search_documentation` / `read_documentation`: Ground service limits, CDK patterns, and Well-Architected guidance against current AWS docs.
- `get_regional_availability` / `list_regions`: Verify feature support in `ap-northeast-1` (e.g., Aurora DSQL, CloudFront VPC Origin, Lambda Web Functions).
- `retrieve_skill`: Fetch domain-specific AWS guidance.
- `run_script` / `get_tasks` / `get_presigned_url`: Inspect resources and execute AWS commands.

### 3.4 Companion CLIs (`infra/aws/`)

- **AWS CLI v2** + **Bun** (`bunx cdk synth`, `bunx cdk diff`, `bun run test` in `infra/aws/{light,standard}/`)

---

## 4. Microsoft Azure (`azure/`) Tooling

Azure architecture design, Well-Architected Framework (WAF) validation, Azure Verified Modules (AVM) lookup, and Bicep authoring rely on **three official Microsoft MCP servers**.

### 4.1 Prerequisites

- **For `microsoft-learn`:** None (public remote Streamable HTTP endpoint).
- **For `bicep-mcp` (`Azure.Bicep.McpServer`):** **.NET 10 SDK** (provides `dnx`).
- **For `azure-mcp` (`@azure/mcp`):** **Node.js LTS** (provides `npx`).
- **Companion CLIs (`infra/azure/`):** **Azure CLI** (`az login`, `az bicep build`, `az bicep lint`, `az bicep build-params`).

### 4.2 MCP Client Configuration

Add all three servers to your MCP client configuration (the `mise exec` wrapper below is optional — if `dnx` and `npx` are directly on your `PATH`, you can invoke them directly):

```json
{
  "mcpServers": {
    "microsoft-learn": {
      "url": "https://learn.microsoft.com/api/mcp"
    },
    "bicep-mcp": {
      "command": "dnx",
      "args": [
        "-y",
        "Azure.Bicep.McpServer"
      ]
    },
    "azure-mcp": {
      "command": "npx",
      "args": [
        "-y",
        "@azure/mcp@latest",
        "server",
        "start",
        "--namespace",
        "cloudarchitect",
        "--namespace",
        "get_azure_bestpractices"
      ],
      "env": {
        "AZURE_MCP_COLLECT_TELEMETRY": "false"
      }
    }
  }
}
```

> **Using `mise` (recommended on macOS/Linux when managing multiple runtimes):** Replace `"command": "dnx"` with `"command": "/opt/homebrew/bin/mise"` and `"args": ["exec", "dotnet@10", "--", "dnx", "-y", "Azure.Bicep.McpServer"]`, and similarly `"args": ["exec", "node@lts", "--", "npx", "-y", "@azure/mcp@latest", ...]` so GUI-launched agents always pick up the pinned tool versions.

### 4.3 Roles of Each Azure MCP Server

1. **`microsoft-learn` (`https://learn.microsoft.com/api/mcp`)**
   - Tools: `microsoft_docs_search`, `microsoft_docs_fetch`, `microsoft_code_sample_search`.
   - Ground Azure Container Apps, Cosmos DB, PostgreSQL Flexible Server, Entra ID, and Key Vault specifications directly against Microsoft Learn.
2. **`bicep-mcp` (`Azure.Bicep.McpServer`)**
   - Tools: `list_azure_resource_types`, `get_azure_resource_type_schema`, `get_bicep_best_practices`, `list_avm_metadata`, `build_bicep`, `build_bicepparam`, `format_bicep_file`.
   - Verify exact API versions, AVM module parameters (`br/public:avm/...`), and Bicep syntax/lint cleanliness.
3. **`azure-mcp` (`@azure/mcp`)**
   - Namespaces enabled: `cloudarchitect`, `get_azure_bestpractices` (keeping the active toolset focused on architecture design; add resource namespaces only if you need live Azure queries through MCP).

---

## 5. Troubleshooting

| Symptom | Cause | Resolution |
| :--- | :--- | :--- |
| MCP server fails to start (`ENOENT: uvx`, `dnx`, or `npx`) | GUI agent does not inherit shell `PATH` | Set `command` to the absolute binary path (e.g., `/opt/homebrew/bin/uvx` or `/opt/homebrew/bin/mise`) |
| `aws-mcp` returns auth/credential errors | Expired AWS SSO session or wrong profile | Run `aws sso login --profile <your-profile>` and confirm `--profile` matches `~/.aws/config` |
| Opening `https://learn.microsoft.com/api/mcp` in a browser returns `405 Method Not Allowed` | Expected behavior for a Streamable HTTP MCP endpoint | Configure it in your MCP client rather than visiting it in a browser |
| `drawio` CLI crashes with `GPU process isn't usable` | Electron GPU initialization fails in VMs, remote desktops, or headless CI | Append `--disable-gpu` (or `--disable-acceleration`) to the `drawio` command |
| macOS `drawio` fails with `Unable to find helper app` | The binary inside `draw.io.app` was copied or symlinked outside the bundle | Use Homebrew's `drawio` command or `/Applications/draw.io.app/Contents/MacOS/draw.io` directly |
| Some icons disappear when viewing `.drawio.svg` on GitHub | External image URLs are blocked by GitHub's Content Security Policy | Embed external SVG icons inline as `data:image/svg+xml` data URIs in `.drawio` and re-export with `-x -f svg -e` |
