# ADR-024: Short-Lived Raw Access Token Wire Grants and SecretEnvelope Isolation

- **Status:** Accepted
- **Date:** 2026-12-17
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** ADR-007; ADR-008; ADR-011; ADR-015; ADR-021
- **Dependent REQ IDs:** REQ-400, REQ-417, REQ-431, REQ-433, REQ-437–REQ-439
- **Supersedes:** None

## Context

AI Crew Suite has two sides to the Token Broker wire contract:

- `apps/token-broker` exposes `POST /internal/v1/tokens/exchange` for workload-authenticated credential exchange and refresh.
- `@ai-crew-suite/token-broker-client` is responsible for hydrating the HTTP response inside `@ai-crew-suite/capability-adapter` through `HttpTokenBrokerClient`.

Those boundaries currently leave an ambiguity. A redacted, JSON-serialized `SecretEnvelope` contains no usable access credential, while an opaque lease reference or a raw access token would imply materially different runtime, proxy, and SDK requirements. The client must therefore receive a wire representation that can be rehydrated into a real, in-memory `SecretEnvelope` without putting the credential into Temporal history, workflow state, logs, or LLM context.

Two viable architectures exist:

| Dimension | Option 1: Short-Lived Raw Access Token Over Authenticated Transport | Option 2: Opaque Lease Reference + Outbound Egress Proxy / Gateway |
| --- | --- | --- |
| **How it works** | `execution-worker` calls `POST /internal/v1/tokens/exchange` over mTLS or workload-authenticated transport. The broker exchanges or refreshes the credential and returns a short-lived, scope-bound access token. `token-broker-client` hydrates an in-memory `SecretEnvelope` with non-enumerable secret fields and `[REDACTED:SECRET_ENVELOPE]` `toJSON()`, `toString()`, and `util.inspect.custom` behavior, then discards it when the attempt finishes. | `execution-worker` calls `/internal/v1/tokens/exchange` and receives only an opaque `lease_...` ID. Outbound HTTP/HTTPS traffic is routed through an egress proxy or gateway that presents the lease to the broker, resolves the live credential, and injects `Authorization` headers on the wire. |
| **Security & Blast Radius** | Refresh tokens, DEKs, and provider client secrets remain in the broker. A short-lived, destination-bound access token enters trusted worker memory only for one attempt. A compromised trusted HTTP driver or buggy worker code can expose the token, so the launch trust boundary is material. | The worker never receives the raw access token, so it has the strongest isolation from process-memory disclosure and subprocess inspection. The trust moves to the broker-aware proxy and lease-resolution path. |
| **Infrastructure & Complexity** | Low. It uses the existing broker HTTP route, `HttpTokenBrokerClient`, `SecretEnvelope`, and first-party HTTP capability drivers. Standard external brokers and token-exchange providers already return short-lived access tokens over TLS. | High. It requires a dedicated outbound MITM/egress proxy or gateway, a lease-resolution endpoint, proxy trust and certificate operations, and special handling for SDKs and protocols that do not naturally route through HTTP interceptors. |
| **Fit with Current Codebase** | High. It directly aligns with the existing `SecretEnvelope` contract and `kind: 'http'` capability drivers while preserving provider-neutral broker exchange. | Low for launch. No broker-aware egress consumer or proxy exists, and the SDK-based capability model (`Octokit`, Kubernetes, gRPC, and similar drivers) would require protocol-specific integration or a compatibility-breaking wrapper. |

## Decision

AI Crew Suite adopts **Option 1 (Short-Lived Raw Access Token Over Authenticated Transport)**.

1. **External-broker compatibility (`ADR-015`):** Standard external brokers and KMS/OIDC token-exchange providers, including OpenBao, HashiCorp Vault, and Keycloak/OIDC, natively return short-lived access tokens over TLS. They do not require AI Crew Suite to invent an opaque lease protocol or custom lease-resolution middleware to remain compatible.
2. **Zero extra proxy infrastructure:** This option avoids deploying and operating an outbound MITM/egress proxy and avoids breaking capability SDKs and drivers that accept access tokens directly.
3. **Direct alignment with `SecretEnvelope`:** `token-broker-client` rehydrates the authenticated wire DTO into a real `SecretEnvelope` inside `execution-worker`. The secret remains in memory, is not exposed by `JSON.stringify`, Temporal histories, logs, or LLM context, and trusted HTTP capability drivers can attach it to `Authorization` headers cleanly.

### Mandatory `capability-adapter` Driver Restriction

`SecretEnvelope` leases may be passed **only** to trusted in-process HTTP capability drivers (`kind: 'http'`). They must never be serialized into environment variables, CLI arguments, or `stdin` for subprocess capabilities (`kind: 'subprocess'`). Subprocess capabilities may receive only non-secret inputs, explicit provider-neutral references, or a separately designed broker-mediated execution mechanism.

### Mandatory Risk Mitigations

1. **In-Process Code Interception:** Only trusted, signed skill packs and reviewed first-party capability code may run inside `execution-worker`. Arbitrary untrusted code execution in the worker process is forbidden under `ADR-011`.
2. **Same-UID Subprocess Memory Inspection (`/proc/<ppid>/mem`):** Run `kind: 'subprocess'` tools under a separate unprivileged UID or in a sandboxed container/runner. Worker container specifications must set `PR_SET_DUMPABLE=0` and drop `CAP_SYS_PTRACE`, preventing a child binary from reading the parent worker heap.
3. **Post-Unwrap Leakage via HTTP Client / SDK Errors:** Restrict `SecretEnvelope` unwrapping exclusively to our thin `fetch` wrapper. Immediately before attaching `Authorization`, the wrapper must verify `url.origin === lease.destinationOrigin`. Pass every HTTP driver error through `RedactionEngine` with `STRICT_REDACT` before logging it, throwing it into Temporal, or returning it to an agent.
4. **Minute-Scale Token Lifetime vs. Single-Request Enforcement:** Request minimal scopes and the shortest TTL supported by the exchange provider at exchange time, pin `destinationOrigin` to the intended destination, and reserve Option 2 (the outbound egress proxy) only if untrusted third-party code execution in the worker is ever introduced.

## Alternatives Considered

1. **Opaque Lease Reference + Outbound Egress Proxy / Gateway (Option 2):** Rejected for launch because of the operational complexity of a dedicated egress proxy, incompatibility with standard external OIDC/Vault token exchange without custom lease middleware, and the absence of an untrusted in-worker code execution requirement under `ADR-011`.
2. **Serialized Redacted JSON `SecretEnvelope` Over HTTP:** Rejected because returning redacted metadata produces an unusable lease on the client and cannot support an HTTP capability driver's `Authorization` header.

## Consequences

- `token-broker-client`, especially `HttpTokenBrokerClient`, must rehydrate the authenticated wire response into a real in-memory `SecretEnvelope`; `expiresAt` must become a `Date`, and secret-bearing fields must remain non-enumerable and non-serializable.
- `capability-adapter` must enforce `kind: 'http'` access to `SecretEnvelope` leases and must reject any attempt to pass a lease to `kind: 'subprocess'` capabilities.
- The capability HTTP driver must validate `url.origin === lease.destinationOrigin` immediately before attaching `Authorization`, and must use the shared thin `fetch` wrapper exclusively for this unwrap operation.
- `RedactionEngine` must receive HTTP/SDK errors in `STRICT_REDACT` mode before they reach logs, Temporal, or LLM-visible results.
- Deployment container specifications must harden process memory by setting `PR_SET_DUMPABLE=0`, dropping `CAP_SYS_PTRACE`, and isolating `kind: 'subprocess'` tools under a separate unprivileged UID or sandboxed runner.
- Option 1 preserves the custody and delegation boundaries established by `ADR-015` and `ADR-021`: the broker owns exchange and refresh, while the worker receives only a short-lived, destination-bound credential for a bounded attempt.
- Option 2 remains a reserved future seam if the launch trust model changes to permit untrusted third-party code inside `execution-worker`.
- This decision reinforces the governance and supply-chain boundaries of `ADR-007` and `ADR-011`, the secret redaction posture of `ADR-008`, and the runtime contracts of `ADR-015` and `ADR-021`.

## Sources

- `TOKEN_BROKER_ANALYSIS.md` — Wire-level grant semantics and `SecretEnvelope` transport analysis
- `packages/capability-adapter/src/broker-client.ts` — `HttpTokenBrokerClient` and `POST /internal/v1/tokens/exchange`
- `packages/workflow-core/src/governance/broker-contracts.ts` — `CredentialLease` and `SecretEnvelope` in-memory contract
- `apps/token-broker/src/main.ts` — Broker exchange route and workload authentication
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — Capability governance and approval authority
- `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — Shared redaction and compliance posture
- `docs/adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md` — Trusted plugin distribution and execution boundary
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — Broker custody and external credential exchange compatibility
- `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md` — Token Broker identity, standing, and destination binding
