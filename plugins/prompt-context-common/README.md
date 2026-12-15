# `@ai-crew-suite/plugin-prompt-context-common`

Isomorphic TypeScript contracts, wire DTOs, and Backstage permission definitions shared across the frontend UI (`@ai-crew-suite/plugin-platform`), the Backstage backend (`@ai-crew-suite/plugin-prompt-context-backend`), and out-of-process execution workers (`@ai-crew-suite/execution-worker`).

## What Lives Here

- **Context Assembly DTOs:**
  - `PromptContextRequest` & `AssembledPromptContext` — Request and response envelopes for `POST /api/prompt-context/runs/:runId/context/assemble`, including `degradation` (`'none' | 'partial_degraded'`), `omissions` (`'unavailable' | 'plugin_not_installed' | 'optional_over_budget' | 'attachment_incomplete'`), and `attachmentCompleteness`.
  - `ContextSourceKind` (`'catalog' | 'techdocs' | 'kubernetes'`), `ContextSourceRange`, `ContextSourceRequest`, `LoadedContextSource`, `ContextSourceRecord`, and `ContextSourceLoader`.
- **Mention Resolution Contracts:**
  - `MentionResult` — Safe, secret-free representation of resolved Backstage Catalog, TechDocs, or Kubernetes references returned by `GET /api/prompt-context/mentions/resolve`.
- **Backstage Permission Definitions:**
  - Shared `@backstage/plugin-permission-common` permission definitions used by backend route guards and frontend UI permission checks.

## Usage

```typescript
import type {
  AssembledPromptContext,
  ContextSourceRequest,
  MentionResult,
  PromptContextRequest,
} from '@ai-crew-suite/plugin-prompt-context-common';
```

## Architectural Boundaries

- **Strictly Isomorphic:** Every export in this package must run safely in **both browser React bundles and Node.js runtimes**.
- **Prohibited Imports:** Never import Node.js builtins (`node:fs`, `node:crypto`, `node:buffer`, `process`), `@backstage/backend-plugin-api`, `@backstage/backend-defaults`, or database clients (`pg`).
- **No Runtime Logic:** HTTP source loading, Backstage `DiscoveryService` lookups, `RedactionEngine` scrubbing, and PostgreSQL provenance persistence belong exclusively in `@ai-crew-suite/plugin-prompt-context-backend`.
