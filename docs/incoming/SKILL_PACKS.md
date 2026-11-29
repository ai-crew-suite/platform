# Skill Packs

`SKILL` [documentation and reference spec](https://agentskills.io/home)

**Dedicated Skill Repositories.** If you are publishing a standalone repository of reusable skills (e.g., for internal teams or public consumption via CLI tools like `npx skills add owner/repo`), place individual skill folders under a top-level `skills/` directory.

## Example File Layout

```bash
docker-service-scaffold/
├── SKILL.md                           # YAML frontmatter + Markdown workflow
├── scripts/
│   ├── validate-compose.sh            # Bash script (chmod +x)
│   └── check_ports.py                 # Python helper script
├── references/
│   ├── security-standards.md          # Extended Markdown rules
│   └── service-schema.json            # JSON Schema for validation
└── assets/
    ├── Dockerfile.template            # Raw boilerplate file
    └── docker-compose.base.yaml       # YAML starter config
```

## Core Entrypoint: `SKILL.md`

The root `SKILL.md` file uses **YAML frontmatter** (for indexing/routing) and **Markdown** (for step-by-step instructions). Notice how it points the agent to the other folders only when needed.

```markdown
---
name: docker-service-scaffold
description: Scaffolds production-ready Dockerfiles and Docker Compose configurations for internal Node.js microservices. Use when creating a new service container, updating container security, or debugging Compose healthchecks.
compatibility: Requires Docker Engine 24+, Python 3.10+, and Bash.
metadata:
  version: "1.2.0"
  owner: platform-team
---

# Docker Service Scaffolding Workflow

Follow these steps when generating or updating container configurations:

1. **Review Standards**: Read `references/security-standards.md` before writing any Dockerfile instructions.
2. **Copy Base Templates**: Start from `assets/Dockerfile.template` and `assets/docker-compose.base.yaml`, replacing `{{SERVICE_NAME}}` and `{{PORT}}` placeholders.
3. **Check Port Collisions**: Run `python3 scripts/check_ports.py --port {{PORT}}` to verify the port is unclaimed in the monorepo.
4. **Validate Output**: Execute `bash scripts/validate-compose.sh` and confirm it exits `0` before finishing.
```

- **YAML Frontmatter.** Requires `name` and `description` fields. The `description` acts as the semantic trigger that tells the agent when to load the skill. Optional fields include `license`, `compatibility` (environment/OS requirements), and custom `metadata` like `version` or `author`.

| Field           | Required | Constraints                                                  |
| :-------------- | :------- | :----------------------------------------------------------- |
| `name`          | Yes      | Max 64 characters. Lowercase letters, numbers, and hyphens only. Must not start or end with a hyphen. |
| `description`   | Yes      | Max 1024 characters. Non-empty. Describes what the skill does and when to use it. |
| `license`       | No       | License name or reference to a bundled license file.         |
| `compatibility` | No       | Max 500 characters. Indicates environment requirements (intended product, system packages, network access, etc.). |
| `metadata`      | No       | Arbitrary key-value mapping for additional metadata (a map from string keys to string values). |
| `allowed-tools` | No       | Space-separated string of pre-approved tools the skill may use. (Experimental) |

- **Instruction Body.** Concise, procedural Markdown detailing the workflow, inputs, expected outputs, and verification steps. Keep `SKILL.md` lean (ideally under 5,000 tokens) and offload bulky style guides or examples into `references/` so they are only read when necessary.

## Executable Helpers: `scripts/`

Files in `scripts/` are standard executable programs (**`.sh`**, **`.py`**, **`.js`/`.ts`**) that the agent runs via its terminal tool rather than trying to compute logic in its context window.

- **`scripts/validate-compose.sh` (Bash):** Runs linters or dry-runs so the agent gets deterministic pass/fail feedback.

  ```bash
  #!/usr/bin/env bash
  set -euo pipefail
  docker compose -f docker-compose.yaml config --quiet
  echo "Compose syntax valid."
  ```

- **`scripts/check_ports.py` (Python):** Parses existing repository files and returns structured JSON or exit codes.

## On-Demand Context: `references/`

Files in `references/` are **`.md`**, **`.json`**, or **`.yaml`** specifications that are too bulky to keep in `SKILL.md` on every run.

- **`references/security-standards.md` (Markdown):** Detailed checklists (e.g., "Always pin base image digests," "Run as non-root `node` user," "No `latest` tags") that the agent reads only when actively modifying a Dockerfile.
- **`references/service-schema.json` (JSON Schema):** Formal schema definitions or OpenAPI specs the agent can inspect to ensure generated configs match internal platform contracts.

## Copy-Pasteable Outputs: `assets/`

Files in `assets/` are **raw templates, configs, or binary assets** (`.template`, `.yaml`, `.toml`, `.sql`, `.png`) meant to be copied into the target repository rather than parsed as instructions.

- **`assets/Dockerfile.template` (Plaintext / Dockerfile):**

  ```dockerfile
  FROM node:22-alpine AS builder
  WORKDIR /app
  COPY package*.json ./
  RUN npm ci --only=production
  USER node
  EXPOSE {{PORT}}
  CMD ["node", "dist/index.js"]
  ```

- **`assets/docker-compose.base.yaml` (YAML):** A pre-configured Compose snippet with standard logging drivers, memory limits, and healthcheck blocks ready for the agent to copy and customize.

## Normal Packaging Considerations

When distributing skills across teams, repositories, or different agent clients, account for the following packaging patterns:

- **Multi-Client Compilation & Bridges.** While `SKILL.md` is a cross-platform standard supported by Claude Code, Cursor, GitHub Copilot, and Codex CLI, client-specific discovery paths and manifests still vary. Many teams maintain a single canonical `skills/*/SKILL.md` source and use a lightweight build script or symlink strategy to generate client-specific wrappers (such as `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, or `.github/agents/*.agent.md`).
- **Dependency & Runtime Isolation.** Skills that bundle executable scripts in `scripts/` face environment drift across developer machines and cloud sandboxes. Organizing script-heavy skills in a monorepo with per-skill dependency files (like `requirements.txt` or isolated virtual environments) prevents dependency conflicts. Always document runtime prerequisites in the `compatibility` frontmatter field.
- **Security & Supply Chain Hygiene.** Because agents with shell access execute instructions and scripts described in `SKILL.md`, treat skill packages like executable dependencies. Avoid hardcoding credentials (require explicit environment variables instead), prohibit XML angle brackets (`< >`) in YAML frontmatter to prevent prompt injection into the system prompt, and pin versions or commit hashes when consuming external skill packs.
- **Licensing & Evaluation.** Public or enterprise skill repos often split licensing (e.g., MIT for `scripts/` and CC-BY-SA-4.0 for `SKILL.md` content) and include an `evals/` or `checkpoints.yaml` directory to run automated regression checks against representative prompts before merging updates.

## Supply-Chain Controls

### Purpose-Built Skill & Tool Instruction Scanners

Standard SAST tools miss threats hidden in natural language (`SKILL.md`) or MCP tool descriptions. These open-source libraries are specifically built to detect prompt injection, tool poisoning, and intent mismatches:

- **Cisco AI Defense Skill Scanner** (`cisco-ai-defense/skill-scanner`)
  - **How it works:** Combines deterministic pattern rules (YAML + YARA-X), Python AST/dataflow analysis, and an optional LLM-as-a-judge evaluated via a bounded CEL policy engine.
  - **What it catches:** Prompt injection, hidden instructions, data exfiltration flows across `SKILL.md` and `scripts/`, and alignment between declared purpose and actual code behavior.
  - **Companion tool:** Cisco MCP Scanner audits MCP server tool descriptions and schemas for cross-tool shadowing and unsafe commands.
- **Snyk Agent Scan** (formerly Invariant `mcp-scan`, runnable via `uvx snyk-agent-scan`)
  - **How it works:** Performs static and semantic inspection across `SKILL.md` files, skill directories, and MCP configurations without executing them.
  - **What it catches:** Embedded prompt injections, obfuscated shell payloads (e.g., base64-encoded `curl | bash` instructions disguised as prerequisites), credential harvesting, and tool poisoning.
  - **Pinning support:** Includes built-in **tool pinning** (hashing tool descriptions and schemas) to detect post-approval "rug pulls" when an upstream server silently alters a tool's instructions.
- **[NVIDIA SkillSpector](https://docs.nvidia.com/skills/scanning-agent-skills)** (`NVIDIA/SkillSpector`)
  - **How it works:** Runs fast deterministic checks by default (`--no-llm`) with optional LLM semantic intent comparison, outputting **SARIF** reports that integrate cleanly into GitHub Code Scanning or Backstage security plugins.
  - **What it catches:** 68+ patterns across 17 categories including trigger abuse, privilege escalation, overbroad permissions, and system prompt leakage.

### Traditional Code, Secret & Integrity Scanners

Because skills bundle executable helper scripts (`scripts/*.py`, `*.sh`, `*.ts`) and Markdown files that are vulnerable to invisible Unicode smuggling, pair semantic scanners with standard AppSec tooling:

- **Static Analysis (SAST):** Run **Semgrep** or **Bandit** (for Python) and **ShellCheck** (for Bash) against the `scripts/` directory to block arbitrary network calls, unsafe subprocess invocations, or dynamic `eval` patterns.
- **Secret & Credential Scanning:** Run **Gitleaks** or **TruffleHog** across the entire skill folder (`SKILL.md`, `references/`, `assets/`, and `scripts/`) to ensure authors haven't hardcoded API tokens or internal endpoints.
- **Hidden Unicode / Obfuscation Linting:** Check `SKILL.md` and `references/*.md` for bidirectional text overrides (`U+202E`) and zero-width characters (`U+200B`, `U+200D`)—a common vector ("Rules File Backdoor") used to hide malicious instructions from human PR reviewers while still feeding them to the LLM. Simple regex linters or tools like `eslint-plugin-no-invisible-characters` catch these deterministically.

### Architectural Enforcement in Backstage

For a Backstage-hosted agentic platform, you can wire these tools into two enforcement gates:

1. **Pre-Catalog CI Gate (GitHub Actions / GitLab CI):**
   - Run `skill-scanner` / `snyk-agent-scan` + Semgrep + Gitleaks on every PR touching a skill repository.
   - Output **SARIF** or JSON reports so failed checks block merges automatically.
2. **Catalog Ingestion & Runtime Pinning:**
   - In your Backstage Entity Provider (where you discover `SKILL.md` or `catalog-info.yaml` resources), require external skill references to resolve to an **immutable Git commit SHA or OCI digest** rather than a floating branch (`main` or `latest`).
   - Compute and store a **SHA-256 content hash** of the skill directory (and any linked MCP tool schemas) in the entity metadata/annotations at discovery time, and verify that hash in your agent runtime before mounting the skill into context.