# Requirements Index

**Status:** Draft
**Last updated:** 2026-12-01

This index is the shared guide for writing, numbering, and finding AI Crew Suite requirements. Release scope (what the first public release must deliver) lives in [RELEASE-SCOPE.md](./RELEASE-SCOPE.md). Exploratory architectural design proposals live in [../rfc/00-RFC-INDEX.md](../rfc/00-RFC-INDEX.md) (`RFC-###`) until accepted into [../adr/00-ADR-INDEX.md](../adr/00-ADR-INDEX.md) (`docs/adr/ADR-###-<slug>.md`).

Requirement files describe **contracts and ownership**, not package or source-file boundaries. The current plugin layout is provisional; do not name packages in a `shall` statement unless the package boundary is itself the requirement.

## 1. Subsystem Files & Pre-Allocated ID Blocks

`REQ-###` IDs are globally unique, never renumbered, and never reused. Gaps are expected. Each subsystem pass draws IDs **only** from its own blocks, so parallel passes cannot collide. Use the primary block first; use the overflow block only after the primary block is exhausted.

| Subsystem | Requirements File | Primary Discovery Source | REQ Primary Block   | REQ Overflow Block  | RFC Block |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 00 Cross-Cutting (NFRs, Security, Observability, Testing) | [07-nfrs-security-observability.md](./07-nfrs-security-observability.md) | [07-nfrs-security-observability.md](../discovery/07-nfrs-security-observability.md) | `REQ-001`–`REQ-099` | `REQ-700`–`REQ-779` | `RFC-001`–`RFC-099` |
| 01 Workflow Authoring & Graph Definition SDK | [01-workflow-authoring-sdk.md](./01-workflow-authoring-sdk.md) | [01-workflow-authoring-sdk.md](../discovery/01-workflow-authoring-sdk.md) | `REQ-100`–`REQ-199` | `REQ-950`–`REQ-969` | `RFC-100`–`RFC-199` |
| 02 Durable Execution & Orchestration Engine | [02-durable-execution-engine.md](./02-durable-execution-engine.md) | [02-durable-execution-engine.md](../discovery/02-durable-execution-engine.md) | `REQ-200`–`REQ-299` | `REQ-780`–`REQ-849` | `RFC-200`–`RFC-299` |
| 03 Agent Reasoning & Inference Runtime | [03-agent-reasoning-runtime.md](./03-agent-reasoning-runtime.md) | [03-agent-reasoning-runtime.md](../discovery/03-agent-reasoning-runtime.md) | `REQ-300`–`REQ-399` | `REQ-900`–`REQ-929` | `RFC-300`–`RFC-399` |
| 04 Tool & Capability Registry | [04-tool-and-capability-registry.md](./04-tool-and-capability-registry.md) | [04-tool-and-capability-registry.md](../discovery/04-tool-and-capability-registry.md) | `REQ-400`–`REQ-499` | `REQ-850`–`REQ-899` | `RFC-400`–`RFC-499` |
| 05 Context, Memory & Knowledge Retrieval | [05-context-memory-and-rag.md](./05-context-memory-and-rag.md) | [05-context-memory-and-rag.md](../discovery/05-context-memory-and-rag.md) | `REQ-500`–`REQ-599` | `REQ-930`–`REQ-949` | `RFC-500`–`RFC-599` |
| 06 Backstage Control Plane & Surface Layer | [06-backstage-control-plane.md](./06-backstage-control-plane.md) | [06-backstage-control-plane.md](../discovery/06-backstage-control-plane.md) | `REQ-600`–`REQ-699` | `REQ-970`–`REQ-989` | `RFC-600`–`RFC-699` |
| Reserved (index maintainer / AUDIT corrections only) | — | — | `REQ-990`–`REQ-999` | — | — |

**Notes:**

- The cross-cutting file keeps the discovery filename (`07-…`) for traceability but owns the `REQ-0xx` block. `docs/PLANNING.md` proposed `07-cross-cutting-requirements.md`; this index supersedes that name.
- Overflow sizes are weighted by discovery volume (cross-cutting 160 sections, 02 155, 04 133, 06 138, 03 111, 01 74, 05 70). If a pass exhausts both blocks, stop and request a new block in this table rather than borrowing another subsystem's range.
- Files listed above do not exist until their SUBSYSTEM pass runs.
- `ADR-###` numbers are assigned sequentially in the `ADR_BATCH` pass only. Subsystem passes never create `ADR-###` IDs.

### Other ID prefixes (defined in [RELEASE-SCOPE.md](./RELEASE-SCOPE.md))

| Prefix   | Meaning | Where defined |
| :--- | :--- | :--- |
| `CD-##`  | Confirmed Direction item (may justify `Scope Basis: Confirmed`) | RELEASE-SCOPE §2 |
| `DF-##`  | Explicit deferral (the only basis for `Scope: Deferred`)     | RELEASE-SCOPE §4 |
| `SD-##`  | Unresolved scope decision awaiting product-owner sign-off    | RELEASE-SCOPE §5 |
| `CF-##`  | Conflicting discovery notes requiring reconciliation         | RELEASE-SCOPE §6 |
| `BD-##`  | Architectural boundary decision expected to become an `RFC-###` / `ADR-###` | RELEASE-SCOPE §7 |
| `OWN-##` | Unclear canonical ownership between subsystems               | RELEASE-SCOPE §8 |
| `OOS-##` | Explicit non-goal: permanently out of scope (never a launch or post-launch commitment) | RELEASE-SCOPE §9 |

## 2. Scope Labels

Every requirement carries exactly one **Scope** label:

| Scope | Meaning |
| :--- | :--- |
| `Launch` | Must be delivered and verified in the first public release. Being implemented in a late internal layer does **not** demote a `Launch` requirement. |
| `Deferred` | Explicitly excluded from the first public release by a recorded deferral in RELEASE-SCOPE §4. Architecture must not preclude it unless the deferral says otherwise. |
| `Undecided` | Scope depends on an open `SD-##` scope decision, an unresolved `CF-##` / `OWN-##` blocker, or an open `RFC-###`. Cite the blocker in **Links**. |

And one **Scope Basis**:

| Scope Basis | Meaning |
| :--- | :--- |
| `Confirmed` | Traceable to a Confirmed Direction item in RELEASE-SCOPE §2 or an explicit product-owner decision. |
| `Proposed` | Drafted from discovery notes and treated as a launch candidate, but not yet approved. This is the default for SUBSYSTEM passes. |

**Rules:**

- `Launch` + `Proposed` is the normal state for an outlined capability that has not been explicitly deferred.
- Never mark a requirement `Confirmed` on the strength of a discovery note alone.
- Prohibitions ("shall not") are requirements like any other and carry a scope.
- A requirement blocked by an `RFC-###` must be `Undecided` unless its statement is valid under every alternative in that RFC.
- The `Out of Scope` entries in RELEASE-SCOPE §9 (`OOS-##`) are permanent exclusions. Never draft requirements for them and never mark them `Scope: Deferred`; cite the `OOS-##` ID when a discovery heading maps to one.

## 3. Requirement Template (exact)

Copy this block verbatim for every requirement. Keep fields in this order. Use `N/A` rather than deleting a field.

```markdown
### REQ-###: <Short Title>

- **Type:** FR | NFR
- **Scope:** Launch | Deferred | Undecided
- **Scope Basis:** Confirmed | Proposed
- **Statement:** The <actor/component contract> shall <single testable behavior>.
- **Verification:**
  - **Scenario:** <Given/when setup that exercises the statement>
  - **Expected Result:** <Observable outcome that proves the statement>
  - **Failure Behavior:** <Required behavior when the contract is violated or a dependency fails, or `N/A`>
  - **Method:** Unit Test | Type Test | Contract Test | Integration Test | Replay Test | E2E Test | Fault-Injection Test | Inspection | Analysis | Drill
- **Source:** `docs/discovery/<file>.md` — §<Exact Heading Text>
- **Links:** <REQ-###, RFC-###, ADR-###, CD-##, DF-##, OOS-##, SD-##, CF-##, 3.x.PL-##/UR-##, `[CONTRACT-STUB: <NN subsystem-name>]`, or `None`>
- **Notes:** <User-facing context, rationale, V1 failure mode, or `[TBD: threshold]` explanation; omit nothing — use `None`>
```

**Authoring rules:**

1. **One `shall` per requirement.** Split compound behaviors. "And" in a statement is a smell.
2. **Testable.** Each statement must be verifiable by the stated Method. Avoid "robust", "secure", "fast", "appropriate".
3. **No invented numbers.** Do not invent latency, capacity, retention, or budget thresholds. Write `[TBD: threshold]` in the Statement and explain it in Notes. Use a numeric threshold only when it is explicitly supported by an authoritative source, and cite that source.
4. **Contract stubs.** When a requirement depends on a contract owned by another subsystem that is not yet specified, name the expected interface or guarantee and tag it `[CONTRACT-STUB: <target-subsystem>]`. The owning pass must resolve or reject every stub that targets it.
5. **Capability context.** Preserve the plain-English capability explanation from `RELEASE-SCOPE.md` once as the introductory text under the relevant `## 2. Requirements` subsection. Do not copy the same explanation into every resulting requirement; use its capability-map ID in each relevant requirement's **Links** field and keep **Notes** focused on requirement-specific context.
6. **Failure behavior.** Include Failure Behavior whenever it changes the contract (fail-closed authorization, non-retryable errors, replay divergence, suspension instead of failure).
7. **V1 lessons.** Cite V1 / prototype failure modes in Notes as motivation, never as a compatibility requirement.
8. **No packages.** Name contracts (`CapabilityGateway`, `CheckpointStore`, Graph IR) rather than packages or source paths.

## 4. Document Skeleton for Subsystem Files

Each `docs/requirements/NN-*.md` file uses this structure:

```markdown
# Requirements: NN — <Subsystem Name>

**Status:** Draft
**ID Blocks:** REQ-xxx–REQ-yyy (overflow REQ-aaa–REQ-bbb); RFC-xxx–RFC-yyy
**Primary Source:** `docs/discovery/NN-<file>.md`
**Governing ADRs:** <ADR-###, ADR-###, or `None`>
**Active RFCs:** <RFC-###, RFC-###, or `None`>

## 1. Scope & Ownership

- **Canonically Owns:** <Capabilities, state, and runtime boundaries owned by this subsystem.>
- **Consumes From Others:** <Interfaces and guarantees consumed from other subsystems.>
- **Out of Scope:** <Explicitly deferred (`DF-##`), permanently excluded (RELEASE-SCOPE §9 `OOS-##`), or delegated responsibilities.>

## 2. Requirements

### 2.1 <Capability Area Name>

<Requirements using the §3 template (`### REQ-###: <Short Title>`).>

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `<NN subsystem-name>` | <Interface method, input/output shape, or guarantee expected> | `REQ-###` | `Open` |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :--- | :--- | :--- | :--- |
| `OQ-NN-01` | <Product-owner or non-architectural question> | `PO` | `SD-##` |

## 5. Source Coverage Table

<Per §5 of `00-INDEX.md`.>
```

## 5. Source Coverage Table Format

Every SUBSYSTEM file ends with a Source Coverage Table that maps **every** heading in its PRIMARY discovery file. List every `###` heading as a row. List a `####` heading as an indented sub-row (prefix `↳`) when its disposition differs from its parent; otherwise it rolls up to the parent row.

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Agent-Level Provider Restriction Policy (`AgentDefinition`) | L5 | REQ | REQ-101, REQ-102 | — |
| 2 | ↳ §2. Base Contracts | L218 | Non-Normative Note | — | Illustrative TypeScript; contract captured in REQ-110 |
| 3 | §Three-Tier Monorepo Package Split for Worker Portability | L190 | RFC | RFC-101 | Package boundary; depends on BD-02 |

Allowed **Disposition** values (exactly one per row):

| Disposition | Use when | Mapped IDs column |
| :--- | :--- | :--- |
| `REQ` | One or more requirements were drafted from this section | The `REQ-###` IDs |
| `RFC` | The section's substance depends on an unsettled boundary | The `RFC-###` ID(s) (plus any `Undecided` REQs) |
| `ADR` | Already governed by an accepted decision in `docs/adr/` | The `ADR-###` ID(s) (plus covering `REQ-###`s) |
| `Duplicate` | Fully covered by another section or another subsystem's requirement | The covering `REQ-###` / heading |
| `Explicitly Deferred` | Covered by a deferral in RELEASE-SCOPE §4 | The `DF-##` ID(s) |
| `Out of Scope` | Covered by a permanent exclusion in RELEASE-SCOPE §9 | The `OOS-##` ID(s) |
| `Non-Normative Note` | Illustrative code, rationale, stale-prototype caveat, or reference topology | — (Rationale required) |
| `Open Question` | Needs product-owner input and is not an architectural boundary | `SD-##` or `OQ-NN-##` from §4 Open Questions |

Rationale is mandatory for every row except `REQ`.

## 6. Registered Requirements Added in the 2026-12-19 Audit

| Subsystem | Registered IDs | Titles |
| :--- | :--- | :--- |
| 04 Tool & Capability Registry | `REQ-430`–`REQ-440` | Protocol-Generic Provider Instance and Scope Ceiling Enforcement; Egress SecretEnvelope Isolation and Redirect Prohibition; OAuth Consent Binding and Open-Redirect Allowlist; Monotonic Credential Generation and Non-Enumerating Denial; Automated Dormant Credential Sweeper; Upstream Refresh Failure Connection Status Transition; Custody-Optional External Broker Deployment Isolation; Honest Partial Revocation and Incomplete Offboarding State; Outbound Broker and OAuth Endpoint SSRF Protection; Workload-Authenticated Internal Broker Transport; Regional and Sovereignty Ceiling Enforcement |
| 06 Backstage Control Plane & Surface Layer | `REQ-642` | Self-Service Connected Accounts Listing, OAuth Initiation, Disconnect, and Honest Partial State |
| 07 Cross-Cutting NFRs, Security, Observability & Testing | `REQ-052`–`REQ-056` | Regulated-Mode Key Custody and PITR Key-Retention Guardrail; Break-Glass Admin Attribution and Dual-Control Enforcement; Principal Offboarding Erasure with Non-PII Audit Retention; Fail-Closed Mandatory Security Audit Intake; Keyed Non-PII Audit Principal Attribution |
