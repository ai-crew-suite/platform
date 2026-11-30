# RFCs - Design Proposal Index & Staging Log

**Status:** Active design index

This directory (`docs/rfc/`) holds deep-dive **Request for Comments (`RFC-###-<slug>.md`)** documents for architectural boundaries, cross-subsystem contracts, or conflicting discovery notes. An `RFC-###` is a **working design sandbox** used to compare architectures, draft TypeScript contracts / schemas, and align subsystem boundaries before graduating into one or more immutable `ADR-###` files during an `ADR_BATCH` pass.

## How Subsystem Passes Use `docs/rfc/`

1. **Check first.** Search `docs/adr/ADR-*.md`, the **Registry** table below, and [00-ADR-INDEX.md](../adr/00-ADR-INDEX.md) before creating a new RFC.
2. **Confirm it belongs here.** Use an RFC for a material architectural boundary, cross-subsystem contract, or technical trade-off. Product scope calls belong in `SD-##`; simple, low-risk local choices can be resolved during the relevant SUBSYSTEM pass.
3. **Allocate from your subsystem block.** Claim the next free `RFC-###` ID from the block table below and register it in the **Registry** table in the same pass.
4. **Link back.** Reference `RFC-###` in affected `REQ-###` **Links** fields (marking them `Scope: Undecided` while `Draft` or `In-Review`) and in [RELEASE-SCOPE.md](../requirements/RELEASE-SCOPE.md).
5. **Never** assign `ADR-###` numbers inside an RFC; `ADR-###` files are minted strictly during `ADR_BATCH` passes once an RFC reaches `Accepted`.

### RFC ID Blocks

| Block                 | Owner                         |
| :-------------------- | :---------------------------- |
| `RFC-001` - `RFC-099` | Cross-Cutting (`07`)          |
| `RFC-100` - `RFC-199` | 01 Workflow Authoring SDK     |
| `RFC-200` - `RFC-299` | 02 Durable Execution Engine   |
| `RFC-300` - `RFC-399` | 03 Agent Reasoning Runtime    |
| `RFC-400` - `RFC-499` | 04 Tool & Capability Registry |
| `RFC-500` - `RFC-599` | 05 Context, Memory & RAG      |
| `RFC-600` - `RFC-699` | 06 Backstage Control Plane    |

### RFC Lifecycle (`Status` field)

| Status | Meaning |
| :--- | :--- |
| `Draft` | Authoring in progress; open questions or trade-offs still being explored |
| `In-Review` | Complete technical pitch ready for cross-subsystem or PO sign-off |
| `Accepted → ADR-###` | Approved; distilled into `docs/adr/ADR-###-<slug>.md` during `ADR_BATCH` |
| `Rejected / Shelved` | Not pursued; retained for historical context on why the approach failed |
| `Superseded → RFC-###` | Replaced by a newer RFC before an ADR was finalized |

## Individual RFC File Template (`docs/rfc/RFC-###-<slug>.md`)

Copy this structure when creating a new file in `docs/rfc/`.

```markdown
# RFC-###: <Title>

- **Status:** Draft
- **RFC ID:** `RFC-###`
- **Originating Subsystem:** <NN subsystem-name>
- **Impacted Subsystems:** <NN subsystem-name, NN subsystem-name>
- **Related Candidates:** <BD-##, OWN-##, CF-##, SD-##, or `None`>
- **Related Capability Map IDs:** <3.x.UR-##, 3.x.PL-##, or `None`>
- **Dependent REQ IDs:** <REQ-###, REQ-###, or `TBD`>
- **Target ADR(s):** <`TBD` until `ADR_BATCH`, `ADR-###`, or `None (REQ-Only)`>

## 1. Problem Statement & Constraints

<Why this decision is needed now, what discovery notes/conflicts motivate it, and non-negotiable invariants.>

## 2. Proposed Architecture & Shared Contracts

<End-to-end flow, sequence diagram (if multi-subsystem), subsystem boundaries, and shared TypeScript interfaces/schemas.>

## 3. Alternatives Considered & Trade-offs

### Option A: <Name> (Recommended)

- **Pros:** ...
- **Cons / Risks:** ...

### Option B: <Name>

- **Pros:** ...
- **Cons / Risks:** ...

## 4. Failure Modes, Security & Operational Impact

<Temporal replay determinism, redaction/ZDR impact, RBAC/authorization, token/latency budgets, observability.>

## 5. Open Questions & Resolution Checklist

- [ ] <Specific question requiring PO or cross-subsystem sign-off before moving to `In-Review` / `Accepted`>

## 6. Subsystem Responsibility & Target REQ Mapping

<Completed once converged so downstream `SUBSYSTEM` passes know exactly which `REQ-###` contracts to write.>

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `<NN subsystem-name>` | <Single-sentence ownership boundary> | `REQ-xxx` |

## 7. Sources

- `docs/discovery/<file>.md` — §Heading
```

## Registry

| RFC ID | Slug | Owner | Status | Resolves (`BD`/`OWN`/`CF`/`SD`) | Target ADR |
| :--- | :--- | :--- | :--- | :--- | :--- |
| _None yet_ | — | — | — | — | — |