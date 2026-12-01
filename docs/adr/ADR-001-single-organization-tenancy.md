# ADR-001: Single-Organization Tenancy with Opaque Administrative Boundaries

- **Status:** Accepted
- **Date:** 2026-11-30
- **Originating Subsystem:** 02 Durable Execution Engine
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs/Security/Observability
- **Source RFCs:** [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) (tenancy dimension only; its remaining identity and credential-delegation proposals stay open)
- **Related Candidates:** [SD-01](../requirements/RELEASE-SCOPE.md#resolved--sd-01-tenancy-model) (resolves); BD-05 and OWN-12 (tenancy dimension only)
- **Dependent REQ IDs:** None yet
- **Supersedes:** None

## Context

Every subsystem already carries a tenant reference through execution, persistence, credential, routing, quota, and audit contracts, but SD-01 left the meaning of that reference unresolved. The alternatives had materially different isolation and product boundaries: one organization per Backstage installation with logical tenant IDs, multiple organizations per installation, or a SaaS-hosted multi-tenant control plane.

Backstage has no native tenant concept. Its core Catalog, TechDocs, and Search plugins do not provide the cross-organization isolation that hosting mutually untrusted organizations would require. Demultiplexing webhooks and tokens across separate organizational Identity Providers (IdPs) would add another fragile security boundary. A hosted SaaS model would additionally require organization onboarding, billing, and multi-tenant control-plane administration, turning an internal developer platform plugin suite into a standalone SaaS product and adding substantial first-release risk.

The decision must preserve the existing `tenantId` propagation and isolation seams without implying that a normal installation hosts multiple organizations. RFC-201 owns the identity-resolution and propagation mechanics that consume this tenancy definition.

## Decision

A single Backstage installation represents a **single organization by default**. The platform retains `tenantId` as a required routing and isolation primitive within that installation.

1. **Canonical definition.** `tenantId` is a non-empty, opaque string representing an administrative isolation boundary within a single Backstage deployment. Standard single-tenant installations use `"default"`. An enterprise operator may configure the boundary to represent a business unit, subsidiary, or regulated-domain namespace. The value carries no client-interpretable authority and is not optional merely because an installation uses only the default boundary.
2. **Server-side identity contract.** The Backstage backend auth/context resolver defined by RFC-201 resolves `tenantId` strictly on the server from verified user entity claims, group membership, or Catalog namespace mapping. Raw client headers, request bodies, query parameters, model output, and capability arguments never establish tenancy. The configured `"default"` value is selected by trusted server configuration only; it is not a fallback for an unverified caller-supplied value. Resolution failure or an empty resolved value fails closed.
3. **Storage and memory isolation.** Every relational query, state record, and vector namespace enforces `tenantId` through PostgreSQL Row-Level Security (RLS) policies or composite partition keys. Mem0 reads, writes, retention, and retrieval scopes include the verified boundary; unscoped or cross-boundary access is denied.
4. **Encryption and secrets isolation.** Token Broker KMS encryption contexts, Data Encryption Keys (DEKs), and OAuth/PAT connection IDs are scoped to `(tenantId, principalId)`. Credential metadata, ciphertext, and connection lookups cannot be transplanted or used across administrative boundaries.
5. **Execution and routing.** Temporal workflows propagate `tenantId` as an indexed search attribute and as a context header containing a derived, non-secret identity reference. The verified run binding remains authoritative as specified by RFC-201. The value supports per-tenant admission quotas, rate limiting, and provider/driver routing overrides throughout control-plane and worker execution.

**Explicit non-goal:** Multi-organization SaaS hosting, including support for multiple mutually untrusted organizations with separate IdPs inside one Backstage instance, is out of scope. Administrative boundaries in this decision subdivide one organization's installation; they do not claim to turn core Backstage into a cross-organization isolation boundary.

## Alternatives Considered

1. **Multiple organizations per installation** — Would reduce the number of installations and allow shared infrastructure across organizations. Rejected because core Backstage plugins such as Catalog, TechDocs, and Search lack the required cross-organization isolation, while webhook and token demultiplexing across separate IdPs would be brittle and security-sensitive.
2. **SaaS-hosted multi-tenant platform** — Would provide a hosted control plane for many customer organizations. Rejected because organization onboarding, billing, and multi-tenant control-plane operations would change the product from an IDP plugin suite into a standalone SaaS product and add heavy first-release risk.
3. **Remove `tenantId` from single-organization installations** — Would simplify the default configuration and some local examples. Rejected because optional or absent tenant fields would fragment persisted schemas, Temporal envelopes, credential keys, routing policy, and enforcement code, and would make enterprise administrative boundaries a later breaking change.

## Consequences

- All subsystem requirements and implementation plans must retain a required `tenantId`, including installations that only ever use `"default"`. Tests must cover empty, unresolved, spoofed, and cross-boundary values and verify fail-closed behavior.
- Enterprise configurations can isolate business units, subsidiaries, or regulated domains without changing run envelopes, store keys, connection identities, or workflow authoring contracts. Operators remain responsible for configuring the resolver mapping and the administrative meaning of each opaque value.
- PostgreSQL and Mem0 requirements must make tenant enforcement executable through RLS or composite keys rather than relying only on application conventions. Cache, artifact, audit, and other composite scopes must likewise include the verified boundary where applicable.
- Token Broker adapters must bind encryption and connection custody to both tenant and principal. Per-tenant KMS keys or BYOK remain a separate compliance decision under SD-14; ADR-001 requires tenant-scoped encryption contexts and DEKs even when a shared KMS key is used.
- Temporal visibility and interception configuration must support the indexed `tenantId` search attribute and derived context header. Search attributes are not authorization proof; admission, worker, gateway, and broker checks continue to verify the authoritative run binding.
- Per-tenant quotas, rate limits, and provider/driver overrides apply to administrative boundaries. They do not imply organization onboarding, tenant self-service, billing, separate IdP support, or a hosted control plane.
- Any future proposal to host multiple mutually untrusted organizations or offer SaaS multi-tenancy requires a new ADR and a fresh isolation assessment of Backstage core plugins, identity, ingress, storage, execution, and operations.

## Sources

- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-01 Tenancy Model (resolved by this ADR)
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — §2.2 Tenant Reference and ADR-001; §2.3 What May Cross Temporal; §2.9 Credential Storage and Key Protection
- `docs/discovery/02-durable-execution-engine.md` — §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry
- `docs/discovery/04-tool-and-capability-registry.md` — §Strict Logical Tenant Boundary Enforcement; §`CredentialStore` Interface
- `docs/discovery/05-context-memory-and-rag.md` — §Mandatory Scope Columns & Indexing (Fail-Closed Multi-Tenancy); §Strict Mem0 Scoping & Non-Authoritative Context Guardrails
- `docs/discovery/06-backstage-control-plane.md` — §Ingress Principal Extraction & Internal Identity Resolution Endpoint
- `docs/discovery/07-nfrs-security-observability.md` — §Regulatory Data Governance, Cryptographic Tenant Isolation
