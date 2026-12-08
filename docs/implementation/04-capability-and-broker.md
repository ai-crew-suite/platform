# W04 — Capability and Token Broker Implementation Plan

## Authority, scope, and delivery rule

This is the Layer 2 implementation brief for W04 in the [layered implementation plan](./00-IMPLEMENTATION-PLAN.md). The launch boundary is the W04 assignment in that plan's Coverage Matrix: 29 capability requirements and eight cross-cutting requirements, 37 total. Include only those assigned Launch requirements. Deleted or deferred requirements are not restored by gaps in their numbering.

W04 completes the capability taxonomy and frozen registry; the governed stage/invoke/commit gateway; approvals, kill switches, effect reconciliation, skill trust, transport and egress controls; and the Token Broker's B2 consent hand-off, standing, refresh and revocation path. The GitHub and Atlassian adapters in scope are **credential exchange adapters only**, not bundled vendor capability drivers.

Follow the workspace paths and source-root zone declarations in the workspace layout and [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md). The zones below describe contract/adaptation/composition responsibilities, not package-name-based trust. Dependencies point downward: Zone A and B have no Zone C or D imports.

### Assigned requirement coverage

| Requirement | W04 implementation surface | Zone(s) | Responsibility boundary |
| --- | --- | --- | --- |
| REQ-400 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Portable descriptor contract; boot validation and effective classification |
| REQ-401 | `@ai-crew-suite/capability-adapter` | C | Immutable catalog and private executable bindings |
| REQ-402 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Gateway port and one ordered dispatch pipeline |
| REQ-403 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Provider-neutral IDs and category semantics |
| REQ-404 | `@ai-crew-suite/capability-adapter` | C | Deterministic provider-instance and target resolution |
| REQ-405 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Canonical schemas, bounded ingress validation and sanitized diagnostics |
| REQ-406 | `@ai-crew-suite/capability-adapter`; `@ai-crew-suite/reasoning-core` (consumer contract) | B, C | Scoped negotiation and determinate capability availability |
| REQ-407 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Two-phase effects, concurrency baselines and idempotent reconciliation |
| REQ-408 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Approval envelope, digest verification and TTL enforcement |
| REQ-409 | `@ai-crew-suite/capability-adapter` | C | Live cascade and non-overridable kill-switch checks |
| REQ-410 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `apps/token-broker` | A, C, D | Non-executing readiness and required-capability blocking |
| REQ-411 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `@ai-crew-suite/storage-postgres` | A, C | Normalized bounded outcomes and `ArtifactSink` hand-off |
| REQ-412 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Trusted run-context slot injection and provenance enforcement |
| REQ-413 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `apps/token-broker` | A, C, D | Intent-bound, just-in-time credential acquisition |
| REQ-414 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `apps/token-broker` | A, C, D | Standing preservation, no substitution and verified reauthorization |
| REQ-415 | `@ai-crew-suite/capability-adapter`; `apps/token-broker` | C, D | Provider-neutral broker plus registered GitHub/Atlassian exchange adapters |
| REQ-416 | `@ai-crew-suite/storage-postgres`; `apps/token-broker` | C, D | Broker-only credential persistence and key-protection integration |
| REQ-417 | `@ai-crew-suite/storage-postgres`; `apps/token-broker` | C, D | PostgreSQL generation fencing, refresh serialization and account pinning |
| REQ-418 | `@ai-crew-suite/capability-adapter` | C | Immutable skill admission, digest verification and atomic dependency checks |
| REQ-419 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Bounded `load_skill` envelope and per-read authorization |
| REQ-420 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Canonical 30-category taxonomy and driver contract suites |
| REQ-421 | `@ai-crew-suite/capability-adapter`; `apps/execution-worker` | C, D | Typed worker composition-root registration and boot freeze |
| REQ-423 | `@ai-crew-suite/capability-adapter` | C | Server-side-only admission; reject workstation and browser surfaces |
| REQ-424 | `@ai-crew-suite/capability-adapter`; `apps/execution-worker` | C, D | Delegated-runner contract and immutable environment evidence |
| REQ-425 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter` | A, C | Verifier evidence is not publication authority |
| REQ-426 | `@ai-crew-suite/capability-adapter`; `apps/token-broker` | C, D | Central egress, SSRF checks, redirect and credential-destination binding |
| REQ-427 | `@ai-crew-suite/capability-adapter`; `@ai-crew-suite/storage-postgres` | C | Shared output/argument redaction and scope-safe cache behavior |
| REQ-428 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `apps/execution-worker` | A, C, D | Non-null cancellation signal and bounded transport teardown |
| REQ-429 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/reasoning-core`; `@ai-crew-suite/capability-adapter` | A, B, C | Schema-only model projection; no closures or provider clients |
| REQ-011 | `@ai-crew-suite/capability-adapter`; `apps/token-broker` | C, D | Invalid policy, redaction, manifest and transport config fails boot |
| REQ-014 | `@ai-crew-suite/workflow-core`; `@ai-crew-suite/capability-adapter`; `@ai-crew-suite/storage-postgres` | A, C | Verified tenant first, run-record binding and non-enumerating resource denial |
| REQ-015 | `@ai-crew-suite/capability-adapter` | C | Decision-time separation-of-duties check; settlement API remains W06 |
| REQ-016 | `@ai-crew-suite/capability-adapter`; `apps/token-broker` | C, D | Attempt-time re-verification of identity, policy, standing and resource |
| REQ-017 | `@ai-crew-suite/capability-adapter`; `apps/token-broker` | C, D | Expiry/revocation fail-closed; re-consent without broader fallback |
| REQ-018 | `@ai-crew-suite/storage-postgres`; `apps/token-broker` | C, D | Static deployment secrets distinct from broker-held runtime credentials |
| REQ-043 | `@ai-crew-suite/capability-adapter` | C | Runtime skill admission aligned to blocking scanner-neutral CI evidence |
| REQ-044 | `@ai-crew-suite/capability-adapter`; `apps/execution-worker` | C, D | Organization-approved isolated runner and degraded-isolation evidence |

### Package and ownership boundaries

| Surface | W04 responsibility |
| --- | --- |
| `packages/workflow-core` (`@ai-crew-suite/workflow-core`, Zone A) | Consume and preserve the Layer 0 descriptor, identity, gateway, credential-intent, approval and cancellation contracts. Add only portable contract refinements agreed at the W04/W02/W03 boundaries; no I/O, framework, driver, AI SDK runtime or provider imports. |
| `packages/capability-adapter` (`@ai-crew-suite/capability-adapter`, Zone C) | Implement catalog compilation, private driver bindings, gateway pipeline, policy adapter, skill admission/hydration, egress and output adapters, and broker RPC client. |
| `packages/storage-postgres` (`@ai-crew-suite/storage-postgres`, Zone C) | W05 owns the durable store implementations and migrations. W04 specifies and consumes the credential/audit persistence contract and validates storage isolation through the broker role; do not create a second store or migration authority. |
| `apps/token-broker` (`token-broker`, Zone D) | Dedicated B2 composition root and process: broker policy, adapter registration, custody workload identity, credential exchange, custody-store access and audit/OTel bootstrap. It does not poll Temporal. |
| `apps/execution-worker` (`execution-worker`, Zone D) | W02 owns worker lifecycle. W04 supplies the capability Activity bindings and verifies they use the frozen registry and gateway; no capability call runs inside deterministic workflow code. |
| `packages/reasoning-core` (`@ai-crew-suite/reasoning-core`, Zone B) | W03 owns reasoning runtime behavior. W04 publishes only the schema-only, provider-neutral capability projection contract and verifies it contains no executable binding or secret. |
| `plugins/platform-backend` / Backstage host (Zone C / D) | W06 owns public APIs, consent and approval surfaces, tenant resolution and operator controls. W04 defines their gateway/broker contract; the host never imports driver or worker code. |

The actual source-root membership is governed by ADR-019 and the Layer 0 workspace gates, not this table's package shorthand. Keep Backstage extension points closed to the approved set; bind capability drivers, credential adapters and redaction manifests through the worker/broker composition roots, not a new extension point or runtime UI/configuration registration path.

## Prerequisites and consumed contracts

### Layer 0 foundation

W04 starts from the Layer 0 exit evidence in the parent plan; it does not re-open those decisions.

1. **L0.1 and zone gates:** versioned data-only manifests and digest rules exist; driver handlers stay separate from manifests. The workspace dependency gates apply to source roots, and packages remain in their assigned zones.
2. **L0.3 errors:** typed errors and versioned failure envelopes are available for denials, retryable dependencies, access loss, cancellation and uncertain external outcomes. Do not infer a failed write from a timeout.
3. **L0.4 capability and identity ports:** `CapabilityDescriptor`, `CapabilityGateway.stage/invoke/commit`, approval digest envelope, opaque `RunIdentity`, and `TokenBroker.acquire(CredentialIntent)` are established. W04 adds live verification and implementation, not a raw-token lookup or alternate gateway.
4. **L0.4 broker interfaces:** `CredentialStore` is broker-only; `CredentialExchangeAdapter` and `KeyProtectionProvider` are provider-neutral ports. The in-memory `SecretEnvelope` is transient, origin-bound and never valid workflow data.
5. **L0.5 persistence ports:** `RunStore`, `ArtifactSink`, `AuditLogSink` and event contracts are stable. Audit records are identifiers/outcomes only; W04 does not implement a competing audit store.
6. **L0.6 PostgreSQL baseline:** greenfield DDL includes broker custody records with tenant-leading relations, RLS and separate roles. W05 applies and owns migrations; W04 requires a broker role with exclusive custody decrypt rights and non-owner contract tests.

### Layer 1 `workbench` baseline

Consume the running external `workbench` fixture: Backstage client-only host, external Temporal, dedicated execution worker and separate B2 broker target, clean migrated PostgreSQL, authenticated internal transport, distinct workload identities and deterministic fake adapters. Keep the Layer 1 invariant that no real provider credential is required. Extend its synthetic `read` call into gateway and B2 scenarios; do not add another Compose stack, embedded worker, Backstage execution path or local/browser capability.

The only internal service paths needed for this workstream are the plan's closed APIs: Backstage authorization evaluation and B2 `POST /internal/v1/tokens/exchange`. Broker calls must be authenticated as a workload and bound to the authoritative run record; outages are dependency failures, never allow decisions.

### Cross-workstream contracts to publish and consume

| Workstream | Contract consumed / published | Integration gate |
| --- | --- | --- |
| W01 — authoring SDK | Consume compiled descriptor/manifest schemas, capability allow-lists, skill references and child delegation declarations. Publish stable preflight and approval requirement semantics for authoring validation. | Compile-time declarations cannot widen policy, introduce handler code into manifests or make skill metadata an authority source. |
| W02 — durable execution | Consume `RunIdentity`, Activity/cancellation context, typed access-loss outcomes, approval wait/update hand-off and idempotency/reconciliation behavior. Publish attempt-bound gateway and credential acquisition results. | Replay, suspension/resume, retries and child runs re-enter live authorization; W04 owns no workflow lifecycle or retry loop. |
| W03 — reasoning runtime | Publish schema-only eligible tool projection, normalized bounded outcomes and determinate capability availability. Consume reasoning calls only through the gateway contract. | Model-visible schemas contain no closures or vendor types; a model call cannot dispatch or bypass server-side canonical validation. |
| W05 — persistence | Consume authoritative run binding, `CredentialStore`, `AuditLogSink`, `ArtifactSink` and PostgreSQL migration/role fixtures. | Broker-only credential reads, isolated encryption purposes, tenant checks, durable audit and CAS surfaces work with non-owner roles. |
| W06 — Backstage control plane | Publish gateway policy/preflight and broker callback hand-off contracts. Consume server-resolved tenant/principal, consent routes, approval queue/decision endpoint, catalog target resolution and kill-switch configuration. | UI/REST cannot add or mutate registrations; callback is reference-only to the broker; approval settlement remains an atomic W06-owned endpoint. |

### Governing decisions and fixed constraints

- **ADR-007 / RFC-400:** orthogonal descriptor fields; central-first, deny-wins policy narrowing; kill switches first and fresh at commit/invoke; allow-list distinct from egress allow-list; run binding and resource authorization; two-phase effects; action-bound approvals; one responder; child scopes only narrow.
- **ADR-015 / RFC-201 / ADR-021:** provider-neutral broker, intent-bound acquisition, provider-contributed exchange adapters, no raw-token API, no standing substitution, run-record proof, distinct custody and artifact encryption, broker-owned credential data, pinned account and verified resume.
- **B2 isolation:** use the separate `apps/token-broker` process in every environment as selected by the implementation plan. `ephemeral-interactive` remains the custody default; `kms-envelope-custody` is explicit opt-in and requires isolated B2. The service's existence does not imply refresh-token custody is enabled.
- **ADR-008 / RFC-004:** shared centralized redaction engine, irreversible `STRICT_REDACT` only, no restoration vault, no weakened baseline, and the gateway's mandatory argument/output hand-off. Audit acknowledgement `durably_recorded` is not `worm_protected`.
- **ADR-004 / RFC-003:** Git is skill source of truth; immutable SHA/digest and SHA-256 integrity; atomic required guard/dependency validation; skill content is inert and lower trust.
- **ADR-005 / ADR-011:** server-side typed capability boundary only. No workstation, browser automation, WASM driver tier or platform-managed microVM fleet. Repository execution delegates to an approved hardened runner and records its environment; organizational plugin vetting remains the trust model.
- **TTL and concurrency rules:** approvals are bound to a bounded TTL (up to the 30-day human-suspension ceiling); reauthorization defaults to 7 days and is configurable from 1 hour to 30 days. Read authorization cache TTL is at most 30 seconds by default (configurable 0-60 seconds); writes use 0 seconds. Refresh rotation uses PostgreSQL generation/CAS fencing; Redis/single-flight optimization is never the authority.
- **Deferred seams are not launch tasks:** no multi-approver quorum chain, reversible tokenization, DSSE attestation, BYOK key-rotation workflow, `coreServices.connections` adoption, MCP, browser/local execution, or sandbox tier. Preserve relevant schemas/seams without implementing these deferred or prohibited behaviors.

## Ordered implementation tasks

Complete the tasks in order through contract-first integration. Tasks are intentionally bounded by a single implementation responsibility; publish each interface before the dependent workstream integrates it.

### Phase 0 — Establish the port and ownership boundary

1. **Pin W04's contract surface.** Confirm the L0.4 types and failure envelopes for descriptor, gateway requests, `RunIdentity`, `CredentialIntent`, credential lease and approval references. Record only additive, cross-workstream changes through the source contract owner. Prove Zone A declarations compile without adapter/framework/provider imports. (REQ-400, REQ-402, REQ-413, REQ-414, REQ-419, REQ-425, REQ-428, REQ-429)
2. **Bind W05/W06 persistence and control seams.** Agree the credential store metadata/ciphertext boundary, broker DB role, generation CAS, `AuditLogSink` attribution/acknowledgement contract and `ArtifactSink` references with W05; agree callback revision pinning, approval CAS endpoint, policy source and kill-switch feed with W06. Keep DDL and public endpoint ownership with those workstreams. (REQ-408, REQ-416, REQ-417, REQ-011, REQ-014, REQ-015, REQ-016, REQ-018)
3. **Define deterministic seams for W02/W03.** Publish attempt-scoped Activity inputs, cancellation, typed access-loss and uncertain-effect results to W02; publish eligible schema-only tool projections and normalized outcome envelope to W03. Never put credential values or executable closures in these contracts. (REQ-402, REQ-411, REQ-428, REQ-429)

### Phase 1 — Compile and freeze the capability catalog

4. **Implement descriptor validation and canonical category contracts.** Validate all orthogonal descriptor fields, input/output schemas, slot provenance, idempotency strategy, category and recognized policy attributes. Treat unknown security-relevant attributes as elevated risk and reject attempts to lower `riskFloor`, `dataClass` or `trustTier`. Validate provider-neutral IDs and namespaced vendor operations without provider switches in core. (REQ-400, REQ-403, REQ-420)
5. **Implement the worker composition-root registry.** Register descriptors, driver bindings, `CredentialExchangeAdapter`s and redaction manifests through the typed `CapabilityRegistry`; check duplicate IDs, collisions, unresolved dependencies and schema/manifest integrity. Compute a stable `catalogDigest`, deep-freeze the resolved mapping before worker polling or discovery, and reject post-boot/UI/config mutation. Do not add a Backstage extension point. (REQ-401, REQ-421)
6. **Build category contract fixtures and model projection.** Provide deterministic fake implementations and contract suites for all 30 canonical categories. Project only eligible descriptor IDs, descriptions and canonical schemas for reasoning; provider wire normalization may not replace gateway validation or export executable handlers. (REQ-403, REQ-420, REQ-429)

### Phase 2 — Enforce the gateway and policy boundary

7. **Implement one ordered gateway pipeline.** Route every read/write entry through kill switches, central-first policy cascade, capability allow-list, verified run/tenant/principal binding, resource anti-IDOR, standing/credential checks, driver execution, normalized output projection/redaction and optional artifact offload. Keep capability allow-lists distinct from outbound host allow-lists. (REQ-402, REQ-014, REQ-016)
8. **Implement deterministic target resolution and preflight.** Resolve explicit provider instance, then agent default, then module default; report ambiguity rather than guessing. Preflight must not execute a driver or call the model, and must distinguish ready, connect-account, not-served, denied/disabled and required-but-missing states with freshness metadata. (REQ-404, REQ-406, REQ-410)
9. **Enforce canonical validation and argument provenance.** Reject prototype keys and bounded-resource violations before schema parsing; validate against the un-relaxed canonical schema; ignore/reject model-supplied values for `runContext`; apply trusted constraints before target selection; return stable, sanitized diagnostics. (REQ-405, REQ-412)
10. **Implement live, deny-wins policy evaluation.** Compile closed-world policy attributes at boot. Evaluate kill switches before any cascade layer and recheck them plus authorization immediately before every invoke/commit; central policy, tenant/data-class, catalog, workflow and delegation layers may only narrow. Any evaluator/flag-source failure denies; cached permissions and prior approvals cannot override a live denial. (REQ-409, REQ-011, REQ-016)

### Phase 3 — Guard effects and approval-bound commits

11. **Implement stage, baseline capture and OCC.** For writes, stage validates canonical args and policy without mutating upstream state; capture the provider concurrency token and any required baseline artifact. Commit re-reads the live target and rejects stale ETag/base SHA/resource version before mutation. Keep `invoke` for reads and declared single-shot operations while applying the same live gates to writes. (REQ-407)
12. **Implement stable idempotency and effect reconciliation.** Derive logical operation keys from workflow/run/step/args hash, never attempt number. Execute the declared `naturally-idempotent`, `provider-key`, `reconcile-before-retry` or `manual-on-uncertainty` strategy. Record external-effect intent before dispatch and outcome/uncertain outcome after; compensate completed saga steps in reverse order, preserving partial successes. (REQ-407)
13. **Implement approval envelope verification.** Bind canonical args, target resource and descriptor version to the approval digest and run/step reference. At commit re-evaluate policy/kill switch, digest, TTL, descriptor/target freshness, approval generation and responder standing. A modified payload requires a new stage and digest. Without a dry-run preview, allow approval only with the mandatory warning badge unless policy hard-blocks. Multi-responder quorum is not implemented. (REQ-408, REQ-409)
14. **Integrate single-responder decision authorization.** Re-check approver eligibility and separation of duties at decision time; accept only the W06 server-stamped identity and rely on its PostgreSQL status/version CAS for exactly-one settlement. Emit no audit event from raw decision input; append the validated, resolved outcome with identifiers only. (REQ-015)

### Phase 4 — Deliver the isolated B2 broker and credential lifecycle

15. **Implement the B2 intent-validation boundary.** Bind broker API calls to authenticated workload identity and authoritative run record. Verify tenant, principal, connection, run, capability, exact standing, permission set, provider instance and destination before unwrap/refresh. Return only a short-lived in-memory, origin-bound lease to the gateway executor. (REQ-413, REQ-014, REQ-016)
16. **Implement provider-neutral adapter registration and custody modes.** Keep exchange/refresh logic in registered adapters, never provider branches or vendor SDKs in core. Bundle GitHub and Atlassian user-standing exchange adapters only; static service credentials use the root-config factory seam. Keep ephemeral-interactive default, external-broker optional, and KMS-envelope custody explicit and gated on B2. (REQ-415, REQ-018)
17. **Implement broker-only credential storage and key protection.** Separate metadata from ciphertext; bind AEAD context to tenant, principal, provider instance, connection, purpose and generation; keep credential keys, purposes and decrypt grants distinct from artifacts. Integrate `KeyProtectionProvider`, reject invalid production local-key config, and audit each DEK unwrap without credential values. W05 owns DDL and durable adapter. (REQ-416, REQ-018, REQ-011)
18. **Implement refresh rotation, revocation and verified re-consent.** Serialize refreshes using PostgreSQL generation fencing/CAS and re-read state after waits. On crash after provider rotation, refuse stale minting and enter the defined reconnect/access-loss outcome rather than replaying a consumed refresh credential. Pin provider instance and account; bind callback to connector revision, scopes, nonce and expiry; advance connection generation in place and require a verification activity before resume. Classify security revocation as terminal and routine admin revocation as re-consent suspension. (REQ-417, REQ-414, REQ-017)
19. **Enforce standing and TTL behavior at every attempt.** `user`, `service:<scope>` and `service+actor` are distinct authorities. No expired, revoked or insufficient user grant may fall back to service standing. Use 0-second authorization cache for writes, bounded read cache keyed by tenant/principal/capability/standing/connection, immediate invalidation on revocation, and the specified re-consent TTL. (REQ-414, REQ-016, REQ-017)

### Phase 5 — Admit trusted skills and delegated execution evidence

20. **Implement GitOps skill admission and hydration.** Accept only immutable commit/digest references; calculate and verify SHA-256 over pack content and linked schemas. Validate mandatory `SKILL.md` frontmatter, complete required dependencies/guards atomically and allow independent failure only for explicitly optional components. Keep agent edits branch/PR-only; CI emits blocking SARIF or JSON. Hydration reauthorizes each bounded read and verifies digest before mounting lower-trust content. `allowed-tools` cannot expand the gateway-authorized set. (REQ-418, REQ-419, REQ-043)
21. **Enforce server-side execution exclusions.** Reject workstation, local companion, browser automation, local model and browser-profile registrations; provide no implicit fallback to unmanaged endpoints. Authentication walls use durable re-consent or content upload routes owned by the relevant control-plane flow. (REQ-423)
22. **Consume the delegated hardened-runner contract.** Repository builds/tests/scripts run outside Backstage in an organization-approved isolated runner, with no ambient credentials and immutable image/resource/network/base-revision `EnvironmentProfile`. Bind predicate evidence to candidate and verifier/environment digests; passing evidence never grants publication rights, which require separate gateway authorization. Record degraded isolation honestly. Do not build a platform WASM/microVM tier. (REQ-424, REQ-425, REQ-044)

### Phase 6 — Close egress, redaction, caching and cancellation

23. **Implement the outbound destination gate.** Route HTTP capability traffic through the central connector; validate host/domain/CIDR policy, resolved addresses, taint, destination-bound credential and every redirect target. Never forward a credential across origins. Driver contract tests verify network-import/egress hygiene but are not a malicious-code sandbox. (REQ-426)
24. **Implement shared redaction and output projection.** Apply the centralized irreversible redaction engine to arguments before dispatch and structured driver output before history, artifact offload or model delivery. Enforce bounded model-visible content, sanitized UI details and `ArtifactRef` for large results. On redaction or artifact dependency failure, fail closed for regulated/sensitive content. (REQ-411, REQ-427)
25. **Implement scope-safe response caching.** Include tenant, principal/RBAC scope, capability version and normalized arguments in cache identity; honor standing/connection where relevant and invalidate on revocation/version changes. Do not use shared or insecure caches for regulated responses; never use cache hits as authorization. (REQ-427)
26. **Propagate cooperative cancellation.** Require a non-null `AbortSignal` through gateway, HTTP and delegated process adapters. Abort pending transport, stop process groups with the defined bounded escalation, and clean up deterministically without converting cancellation into successful output. Approval waiting remains W02 workflow behavior. (REQ-428)
27. **Fail boot before readiness for invalid W04 configuration.** Compile policy, descriptor/catalog, redaction manifests, TLS/transport and broker configuration eagerly. Reject weakening rules, invalid key custody settings, incomplete mandatory skill guards and registry collisions before worker polling or HTTP discovery. (REQ-011, REQ-401, REQ-421)

## Verification and acceptance matrix

Carry the source requirement's scenario, expected result, failure behavior and method into evidence. Unit/contract suites are hermetic and use deterministic fake drivers, fake exchange adapters and port doubles. PostgreSQL integration uses a clean `workbench` database and non-owner roles; end-to-end gates use external Temporal and synthetic identities, with no live provider credentials or inherited process credentials.

| IDs | Verification layer and scenario | Acceptance and failure evidence |
| --- | --- | --- |
| REQ-400, REQ-403, REQ-420, REQ-429 | Type/contract: register read, reversible/irreversible/unknown writes and untrusted external output across all 30 categories; bind more than one provider shape to a neutral contract; assemble a provider-facing tool projection. | Boot rejects missing/invalid fields, unknown security attributes, collisions and risk-floor downgrades; stable provider-neutral IDs and category suites pass; unmapped operations are `not_served`; projection contains only eligible schemas/descriptions, no closures or clients, and lossy provider normalization fails registration. |
| REQ-401, REQ-421 | Integration: boot replicas with valid and duplicate registrations, then attempt post-boot/config/UI mutation and late registration. | Invalid inputs fail before polling/discovery; identical inputs yield the same frozen catalog digest; bindings stay private; only approved fixed extension points remain. |
| REQ-402, REQ-014, REQ-016 | Contract/integration/replay: invoke from chat, REST, schedule, webhook and child entry points; spoof tenant/run/resource references; revoke policy while paused. | Every path uses the same gateway; authoritative run record and verified tenant/principal govern; cross-tenant mismatch returns non-enumerating denial; next attempt reauthorizes and writes no external effect. |
| REQ-404, REQ-406, REQ-410 | Contract: explicit/default/module-default provider resolution; ambiguous/revoked targets; authorized, denied, disconnected, degraded and model-limited negotiation. | Resolution follows documented precedence without guessing. Preflight is LLM-free/non-executing, reports determinate status and freshness, and required absent capabilities block rather than disappear. |
| REQ-405, REQ-412 | Fault injection: malformed/deep/oversized JSON, prototype keys, model-controlled `runContext` values and constrained user slots. | Canonical un-relaxed schema and trusted context are authoritative; violations fail before driver dispatch with stable field paths and sanitized diagnostics; prompt-taint event is recorded where required. |
| REQ-407 | Replay/fault injection: stage, change baseline or arguments, timeout after external mutation, retry and compensate a partial multi-step effect. | Stage has no external mutation; stale OCC token blocks commit; stable logical key survives retry; reconciliation prevents blind duplicate mutation; reverse compensation preserves visible partial state. |
| REQ-408, REQ-409, REQ-015 | Contract/fault injection: approve then change args/target/version, expire TTL, revoke policy, activate kill switch, submit self-approval and race responders. | Exact action digest and live kill switch/policy are checked immediately before commit. Modified action requires restage; no-preview badge is mandatory; SoD denies; one valid W06 CAS settlement wins and audit is emitted only for resolved decisions. |
| REQ-413, REQ-414, REQ-417, REQ-017 | Broker fault injection/replay: matching and mismatched intents, expired/revoked/insufficient user grant, concurrent replicas, rotation crash, `invalid_grant`, different-account reconnect and resume. | Only matching attempt/origin gets transient lease; no raw-token API/state/log; PostgreSQL generation fence prevents stale refresh; pinned account is preserved; access loss suspends or terminates by classification; never falls back to broader service standing. |
| REQ-415, REQ-416, REQ-018 | Contract/DB integration: register GitHub/Atlassian exchange adapters; exercise development/test, production local-key opt-in and isolated KMS mode; transplant ciphertext across tenant/principal/connection/purpose. | Core contains no provider switch/vendor KMS SDK; unsupported providers fail preflight; static and runtime secrets remain separate; ciphertext decrypts only in original context; artifact keys/rights are distinct; each unwrap yields secret-free audit. |
| REQ-418, REQ-419, REQ-043 | CI/integration: valid pack and deliberate floating pin, digest drift, malformed frontmatter, secret/injection finding, missing mandatory guard, missing optional companion, revoked read and oversized slice. | CI finding emits blocking SARIF/JSON; only immutable, complete, digest-valid pack mounts; required-set failure rejects the whole pack; optional failure is isolated only when declared; each read reauthorizes and tool requests still traverse gateway. |
| REQ-423, REQ-424, REQ-425, REQ-044 | Hermetic E2E: attempt workstation/browser/local-model registration; execute repository candidate in approved runner with credential/network probes; tamper with verifier/evidence; attempt publication after a passing predicate. | Prohibited surfaces are rejected without fallback. Runner has no ambient credential, captures immutable environment profile and reports degraded isolation. Evidence binds candidate/verifier/environment and never authorizes publish; publish requires an independent gateway decision. |
| REQ-426 | Egress fault injection: allowlisted and disallowed hosts, private/resolved addresses, DNS change, redirect across origin, tainted write and wrong credential destination. | Only permitted destinations reach connector; every redirect is checked; credential never crosses origin; SSRF/taint/destination mismatch is typed-denied and audited before request dispatch. |
| REQ-411, REQ-427 | Contract/fault injection: huge logs, binary or malformed output, secret-bearing args/results, cross-user/cross-tenant cache hit, changed capability version, regulated payload and redaction outage. | Model output is bounded; full payload is redacted and claim-checked through artifact port; no raw response reaches history/model; cache is scope/version-bound; regulated content is not shared-cached; failure is fail-closed. |
| REQ-428 | Fault injection: cancel HTTP, streamed/process transport and invocation during approval wait; repeat cancel and simulate adapter without signal support. | Non-null signal reaches adapter, transport stops promptly, process teardown is bounded and deterministic, and cancellation is a typed outcome rather than success-shaped output. |
| REQ-011 | Boot inspection/integration: contradictory transport settings, invalid policy schema, baseline-weakening redaction manifest, unsafe custody config and catalog collision. | Capability worker and broker fail before readiness/polling/discovery. There is no lazy first-run validation or partial registry exposure. |

## Exit criteria and hand-off

W04 is ready for Layer 3 evidence when:

1. All 37 assigned requirement IDs above have passing source-method evidence and a traceable failure-path result; no missing ID is inferred from a numeric range.
2. Capability catalog digest is stable and frozen before polling; no call path can reach a driver around `CapabilityGateway`.
3. A write with retries produces at most one authorized external effect under its declared idempotency/reconciliation strategy; approval, concurrency and kill-switch checks are live at commit.
4. B2 is independently authenticated and has broker-only custody rights. Default ephemeral behavior suspends for verified re-consent; opt-in custody cannot run without isolation, generation fencing and key-policy gates.
5. Skill hydration, egress, output redaction/cache, tenant/resource checks and cancellation all fail closed at their boundaries.
6. W02, W03 and W06 have the published gateway, policy, schema projection and broker callback contracts; W05's audit/credential persistence contracts pass against the non-owner broker role.
7. Hermetic test evidence uses no real provider secrets and accurately distinguishes durable audit intake from WORM confirmation. The evidence demonstrates organizational hardened-runner behavior rather than claiming a platform-built sandbox.

## Source references

- [Layered implementation plan](./00-IMPLEMENTATION-PLAN.md) — CF-12 package layout; L0.1-L0.6; Layer 1 `workbench`; W04 ownership row and Launch Coverage Matrix.
- [Capability requirements](../requirements/04-tool-and-capability-registry.md) — W04-assigned capability requirements and their Verification scenarios.
- [Cross-cutting requirements](../requirements/07-nfrs-security-observability.md) — W04-assigned policy, identity, credential, skill-supply-chain and hardened-execution requirements.
- Governing accepted ADRs: [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md), [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md), [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md), [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md), [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md), [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md), [ADR-021](../adr/ADR-021-tenant-principal-identity-and-delegation.md).
- Governing accepted RFCs: [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md), [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md), [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md), [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).
