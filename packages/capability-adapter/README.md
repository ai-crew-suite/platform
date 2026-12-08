# `@ai-crew-suite/capability-adapter`

> **Architectural Zone:** Zone C (Adapters) — `ADR-019`
> **Workstream Owner:** W04 (`docs/implementation/04-capability-and-broker.md`)

`@ai-crew-suite/capability-adapter` implements the governed capability execution pipeline, boot-frozen capability registry, egress policy enforcement, and broker-facing credential exchange primitives for **AI Crew Suite**.

It ensures that every external tool, API call, or side-effecting action invoked by an agent or workflow step is authorized, run-bound, redacted, and credential-isolated before crossing any process or network boundary.

## Responsibilities

- **Governed `CapabilityGateway` (`stage` / `invoke` / `commit`):**
  - Enforces pre-flight authorization (`PermissionsService` / `PolicyEvaluator`), tenant matching, destination origin binding, and optimistic concurrency preconditions (`ETag` / resource revision baseline tokens) before any external mutation executes.
  - Separates preview/dry-run staging (`stage`) from human-approved execution (`commit`) for irreversible or high-blast-radius operations (`ADR-007` / `RFC-400`).
- **Boot-Frozen `CapabilityRegistry` (`CD-13` / `CD-14`):**
  - Validates capability descriptors, JSON Schemas, standing declarations (`user`, `service:<scope>`, `service+actor`), and driver bindings at worker startup, freezing the registry after boot (`Object.freeze`) so capabilities cannot be dynamically injected at runtime.
- **Built-In Safe Execution Drivers:**
  - **Governed HTTP Connector:** Enforces SSRF/private-IP egress allowlists, destination origin pinning, and post-response `RedactionEngine` scrubbing (`ADR-008`).
  - **Non-Interactive Subprocess Runner (`CDF1`):** Executes sandboxed local commands with closed `stdin`, non-interactive environment guards (`CI=true`, `GIT_EDITOR=true`, `DEBIAN_FRONTEND=noninteractive`), middle-out stdout/stderr truncation (`ArtifactSink` offload), and OS process-group termination (`SIGTERM` → `SIGKILL` after `5s`) on timeout.
- **B2 Token Broker Client & Broker-Only Custody Subpath (`ADR-015` / `ADR-021`):**
  - **Worker-facing client (`src/broker-client.ts`):** Calls the isolated `B2` Token Broker (`POST /internal/v1/tokens/exchange`) with a destination-bound `CredentialIntent` and unwraps short-lived, in-memory `SecretEnvelope`s strictly at egress—never exposing raw tokens to workflow state, logs, or LLM context.
  - **Broker-only entrypoint (`src/broker/`):** Implements `TokenBroker`, `CredentialExchangeAdapter` (GitHub and Atlassian `user`-standing adapters at launch), and `KeyProtectionProvider` (built-in zero-dependency `LocalNodeCryptoKeyProvider` plus optional cloud KMS / Vault Transit adapters).

## Package Entrypoints & Boundary Rules

Per `ADR-019` and `ADR-021`:

| Entrypoint | Consumer | Allowed Capabilities |
| :--- | :--- | :--- |
| `@ai-crew-suite/capability-adapter` | `apps/execution-worker` (Zone D) | `CapabilityGateway`, `CapabilityRegistry`, safe drivers, and `TokenBroker` RPC client (`broker-client`). **Zero access** to `CredentialStore` or KEK decrypt keys. |
| `@ai-crew-suite/capability-adapter/broker` | `apps/token-broker` (Zone D, B2 workload) | `TokenBroker` engine, `CredentialExchangeAdapter` implementations, `KeyProtectionProvider`, and broker-only `CredentialStore` bindings. |

### Prohibited Dependencies

- Must **not** import `@backstage/*` server DI (`coreServices`), `@temporalio/workflow` sandbox internals, or upward Zone D composition roots (`apps/*`).
- Capability drivers must **not** bypass the governed HTTP/egress layer with unguarded raw network clients (`3.7.PL-17`).

---

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.4`, Workstream `W04`)
- **Workstream Plan:** `docs/implementation/04-capability-and-broker.md`
- **Requirements:** `docs/requirements/04-tool-and-capability-registry.md` (`REQ-400`-`REQ-421`, `REQ-423`-`REQ-429`)
- **ADRs & RFCs:** `ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`, `ADR-011`, `ADR-015`, `ADR-021`; `RFC-003`, `RFC-004`, `RFC-201`, `RFC-400`
