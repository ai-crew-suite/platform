# Planning

You should **generate structured requirements and architectural decision records (ADRs) first** before attempting an implementation plan.

## ~~Phase 1: Triage & Normalize Raw Notes~~

## Phase 2: Resolve Scope, RFCs, Requirements & ADRs (The "Contract" Layer)

Once your notes are distilled into ~20–30 pages of dense, structured context, resolve release-scope questions and architectural trade-offs before producing requirements. Use the resulting contracts and decisions as the ground truth for implementation planning.

- **Resolve architectural trade-offs:** Use `RFC-###` documents to explore material boundaries and cross-subsystem contracts; promote accepted decisions to `ADR-###` records.
- **Write Functional & Non-Functional Requirements (FR / NFRs):** After scope and relevant architectural decisions are stable, generate numbered requirements (`REQ-001`, `REQ-002`) per subsystem. Numbering them allows you to force Copilot to cite requirement IDs later when writing the implementation plan.

## Phase 3: Build a Layered Implementation Plan

With requirements and ADRs saved in your repository, Copilot can reference them deterministically via `#file` attachments without needing your hundreds of pages of raw notes.

- **Layer 0: Core Contracts & Types:** Plan the shared interfaces, Zod schemas, error taxonomy, and the fluent builder's public TypeScript signature first. Do not plan Temporal or LLM wiring yet.
- **Layer 1: Vertical Slice (Walking Skeleton):** Plan a minimal end-to-end execution path—one fluent workflow definition, one Temporal workflow/activity wrapper, one mock tool, and one Backstage backend route.
- **Layer 2: Subsystem Expansion:** Generate separate, focused implementation plans for each subsystem (Mem0 integration, Vercel AI SDK streaming bridge, tool layer extension points, guardrails/timeouts) referencing the `REQ-xxx` IDs from Phase 2.
- **Layer 3: Migration & Parity Verification:** Plan how your existing workflows will port to the new fluent API and map your v1 failure modes to integration test cases.

## Practical Copilot Tips for Large Plans

- **Use Custom Instructions (`.github/copilot-instructions.md`):** Document your repo conventions, strict TypeScript rules, Backstage backend patterns, and a rule that Copilot must cite `REQ-xxx` IDs in every implementation task.
- **Force "Gap Analysis" Prompts:** After Copilot generates a plan for a layer, run a second prompt in a fresh chat session: *"Review `#file:plan-layer-1.md` against `#file:requirements.md` and `#file:v1-shortcomings.md`. List every requirement or failure mode that is not explicitly addressed in the plan."*
- **Keep Context Windows Clean:** Start a new Copilot Chat thread for each subsystem or phase. Long threads accumulate stale assumptions and degrade output quality.

## Proposed layout

I’d keep the existing `PLANNING.md` as the guide to the process. In `requirements/`, put the template and ID rules in the index, and give release scope its own short `BASELINE.md`. Keep one requirements file per subsystem, one file per decision in `adr/`, and one file per implementation layer in `plans/`.

```bash
docs/
├── PLANNING.md
├── requirements/
│   ├── RELEASE-SCOPE.md  # Cutover scope, deferrals, open scope decisions
│   ├── 00-INDEX.md  # Navigation, ID rules, requirement template
│   ├── 01-workflow-authoring-sdk.md
│   ├── 02-durable-execution-engine.md
│   ├── 03-agent-reasoning-runtime.md
│   ├── 04-tool-and-capability-registry.md
│   ├── 05-context-memory-and-rag.md
│   ├── 06-backstage-control-plane.md
│   └── 07-cross-cutting-requirements.md  # Security, observability, reliability
├── adr/
│   ├── 0001-determinism-boundary.md
│   ├── 0002-state-and-memory-lifecycle.md
│   ├── 0003-fluent-api-type-inference.md
│   └── 0004-auth-and-tenant-context.md
└── plans/
    ├── 00-INDEX.md  # Layer dependencies and REQ-to-plan coverage
    ├── 01-core-contracts-and-types.md # Layer 0
    ├── 02-walking-skeleton.md         # Layer 1
    ├── 03-subsystem-expansion.md      # Layer 2; split later if needed
    └── 04-migration-and-parity.md     # Layer 3
```

## Copy / Paste Prompt

For the first drafting chat, switch to `MODE: SUBSYSTEM` and set `PRIMARY` to `docs/discovery/01-workflow-authoring-sdk.md`.

```markdown
MODE: SUBSYSTEM | ADR_BATCH | AUDIT
```

```markdown
MODE: SUBSYSTEM
PRIMARY: docs/discovery/01-workflow-authoring-sdk.md
WRITE FILES: YES

You are helping specify AI Crew Suite, a greenfield agentic workflow
platform for Backstage. Where older planning notes conflict with the
direction below, follow this prompt.

## Project Direction

- There are no users, legacy data migrations, or compatibility obligations
  to the LangGraph prototype. Use V1 notes for lessons and failure cases,
  not as a mandate to keep old code or APIs.
- The first public release must deliver the agreed launch scope. Internal
  implementation layers are for sequencing and validation, not releases.
  A feature implemented late is not automatically deferred.
- Treat outlined product capabilities as launch candidates unless explicitly
  deferred. Do not treat every design sketch, optional integration, or
  implementation suggestion as an approved launch requirement.
- The current plugin layout is provisional. Specify contracts and ownership
  before choosing package or source-file boundaries.
- Leave discovery notes, incoming notes, and existing code unchanged.
  Consult `docs/incoming` or `_`-prefixed older notes only to resolve a
  specific ambiguity or recover a missing source.
- Do not implement code or write the Layered Implementation Plan yet.
  If WRITE FILES is NO, return drafts and proposed paths in chat.

## MODE: RFC

Create or update ONLY:

- The relevant `docs/rfc/RFC-###-<slug>.md` files
- `docs/rfc/00-RFC-INDEX.md` (register each RFC)
- `docs/requirements/RELEASE-SCOPE.md` (add links to the relevant RFCs only)

1. Review the unresolved items in `docs/requirements/RELEASE-SCOPE.md` and
   relevant discovery sections. Group related issues by the underlying
   architectural decision, not by capability-map item.
2. Do not create an RFC for a product scope call (`SD-##`) or a simple,
   low-risk local reconciliation. Resolve those directly in release scope
   or during the relevant SUBSYSTEM pass. Create RFCs for unresolved
   architectural boundaries, cross-subsystem contracts, and material
   technical trade-offs.
3. Check `docs/adr/00-ADR-INDEX.md` and the RFC Registry before creating an
   RFC. Reuse an existing RFC when it covers the same decision. Allocate a
   new RFC ID from the appropriate block, create the RFC using the template
   in `docs/rfc/00-RFC-INDEX.md`, and register it in that index.
4. Link each RFC to the relevant `BD-##`, `OWN-##`, `CF-##`, `SD-##`, and
   capability-map IDs. Identify the affected subsystems and the requirements
   that will depend on the decision; use `TBD` for REQ IDs not yet assigned.
   Add a relative link to the RFC from the corresponding capability-map
   entries and unresolved candidate items in `RELEASE-SCOPE.md`. Do not
   otherwise change release scope, decisions, or existing notes in this mode.
5. Summarize proposed RFC groupings and any decisions requiring product-owner
   input in chat. Do not create ADRs in this pass.

## MODE: SUBSYSTEM

Create or update ONLY:
- The target requirements file specified in PRIMARY (e.g., `docs/requirements/01-workflow-authoring-sdk.md`)

Do NOT create or edit individual `docs/adr/ADR-###-*.md` files in this pass.

1. Read PRIMARY in bounded sections. Read `RELEASE-SCOPE.md`, `00-INDEX.md`,
   `docs/rfc/00-RFC-INDEX.md`, and `docs/adr/00-ADR-INDEX.md`. Read
   neighboring discovery sections only to verify boundary contracts.
2. Draft the requirements document using the `00-INDEX.md` template and this
   subsystem's pre-allocated `REQ-###` block. Each requirement must include:
   - **ID & Title:** `REQ-###: <Short Title>`
   - **Metadata:** `Type: FR | NFR` | `Scope: Launch | Deferred | Undecided`
   - **Statement:** One testable "shall" statement. Keep proposed scope
     visibly distinct from approved scope.
   - **Verification:** Scenario, expected result, and verification method
     (include failure behavior where it changes the contract). Do not invent
     ungrounded latency, capacity, or retention thresholds—mark missing
     thresholds as `[TBD: threshold]`.
   - **Source & Links:** Repo-relative path + section heading, plus links to
     related `REQ-###`, `RFC-###`, or `ADR-###` IDs.
3. Enforce single canonical ownership: keep subsystem-specific constraints
   here and platform-wide guarantees in the cross-cutting file. Where a
   requirement depends on an interface owned by another subsystem, state the
   expected contract and tag it `[CONTRACT-STUB: <target-subsystem>]`.
4. **RFCs (`docs/rfc/00-RFC-INDEX.md`):** Use existing RFCs and accepted ADRs
   for decisions already identified before the SUBSYSTEM pass. Do not create
   another RFC for an already-known unresolved decision. If the pass uncovers
   a genuinely new, material architectural boundary (e.g., Temporal replay vs.
   Activity retries, state/memory ownership, fluent typing at branch joins, or
   tenant/principal context without leaking live Backstage credentials into
   Temporal history):
   - First check `docs/adr/00-ADR-INDEX.md` and `docs/rfc/00-RFC-INDEX.md`.
   - If an existing `ADR-###` already governs the boundary, align the
     requirement with its decision and cite `ADR-###` in its **Links** field.
   - If an existing `RFC-###` already covers the boundary, append your
     dependent `REQ-###` IDs to that RFC's **Dependent REQ IDs** field and
     link `RFC-###` in the affected requirement(s) (marking their scope
     `Undecided` if blocked) instead of creating a duplicate.
   - Otherwise, create an RFC only for this newly discovered decision: allocate
     the next free `RFC-###` ID in the appropriate block, register it in
     `docs/rfc/00-RFC-INDEX.md`, create `docs/rfc/RFC-###-<slug>.md`, and link
     it in affected requirements (marking their scope `Undecided` if blocked).
     Summarize the new decision and RFC in chat.
5. End the requirements file with a **Source Coverage Table** mapping every
   heading in PRIMARY to: `REQ-###`, `ADR-###`, `RFC-###`, `Duplicate`,
   `Explicitly Deferred`, `Non-Normative Note`, or `Open Question` (with a
   brief rationale for exclusions). Summarize what you wrote and list any
   decisions needed from me in chat.

## MODE: ADR_BATCH

Create or update ONLY:

- `docs/adr/ADR-001-<slug>.md` through `docs/adr/ADR-00N-<slug>.md`
- `docs/adr/00-ADR-INDEX.md` (mark entries as promoted/merged)
- `docs/rfc/00-RFC-INDEX.md` and accepted RFC files (record promotion to ADR)
- `docs/requirements/*.md` (ONLY to replace `RFC-###` references with `ADR-###` IDs)

1. Read accepted RFCs from `docs/rfc/`, any straightforward boundary decisions
   explicitly approved for direct ADR treatment, and all referenced `REQ-###`
   items across `docs/requirements/*.md`.
2. If multiple accepted RFCs make the same architectural decision, consolidate
   them into one ADR while preserving each RFC's history and promotion link.
3. For each accepted decision, write a short, focused ADR
   (`docs/adr/ADR-###-<slug>.md`) using the Entry Template in
   `docs/adr/00-ADR-INDEX.md`. Do not promote rejected, shelved, or
   REQ-only RFCs to ADRs.
4. Update the promoted RFC files and RFC Registry to `Accepted → ADR-###`,
   update the ADR Registry, and replace the promoted `RFC-###` references in
   affected requirements with their `ADR-###` links.
5. Summarize any decisions requiring explicit sign-off in chat.

## MODE: AUDIT

Do not edit files unless explicitly instructed after review.

1. Compare all drafted `docs/requirements/*.md` files and `docs/adr/ADR-*.md`
   files against `RELEASE-SCOPE.md` and all seven `docs/discovery/` files using
   the Source Coverage Tables to guide targeted verification reads.
2. Report:
   - Unmapped discovery sections or omitted capabilities
   - Duplicate or conflicting requirements across subsystems
   - Unmatched `[CONTRACT-STUB]` interfaces or unclear ownership
   - Untestable "shall" statements or missing verification scenarios
   - Any remaining unresolved `RFC-###` links or broken/duplicate `REQ-###` IDs
3. Separate **Blockers** (must fix before implementation planning) from
   **Follow-ups**. Cite exact `REQ-###` IDs, `ADR-###` IDs, or file headings and
   propose the smallest correction for each.
4. Conclude with a readiness verdict for grounding the Layered Implementation
   Plan.
```

## Codes

| Code         | Name                    | State Type                                     | What It Means                                                | What It Is Intended To Do (Action & Resolution)              |
| ------------ | ----------------------- | ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **`CD-##`**  | **Confirmed Direction** | **Frozen** *(In Scope)*                        | A foundational mandate from project kickoff or repeated discovery notes with zero contradictions. | Anchors release scope. Allows any `REQ-###` tracing to it to be marked **`Scope: Launch`** + **`Scope Basis: Confirmed`** without further approval. |
| **`DF-##`**  | **Explicit Deferral**   | **Frozen** *(Out of Scope)*                    | A capability explicitly cut or postponed from the first public release. | Prevents scope creep. Serves as the **only** valid justification for marking a requirement **`Scope: Deferred`**, while reminding engineers not to paint the release architecture into a corner that blocks it later. |
| **`SD-##`**  | **Scope Decision**      | **Transient** *(Needs Product Owner Sign-Off)* | A product-level ambiguity over whether a capability belongs in v1 (`Launch`) or v2 (`Deferred`). | Queues a binary decision for the Product Owner. Blocks dependent requirements as **`Scope: Undecided`** until signed off and promoted to either **`CD-##`** or **`DF-##`**. |
| **`CF-##`**  | **Conflicting Notes**   | **Transient** *(Needs Reconciliation)*         | Two or more discovery notes contradict each other on behavior, constraints, or design. | Flags an internal contradiction so an LLM doesn't silently guess or generate conflicting `REQ-###`s. Resolved by reconciling the notes into a single **`CD-##`** (if factual), an **`SD-##`** (if product scope), or an **`RFC-###`** (if technical trade-off). |
| **`BD-##`**  | **Boundary Decision**   | **Transient** *(Needs Architecture)*           | An unsettled technical interface, data flow, or invariant spanning subsystems. | Seeds an **`RFC-###`** (and eventually an **`ADR-###`**). Marks blocked requirements **`Scope: Undecided`** until the architectural contract is agreed upon in an `ADR_BATCH` pass. |
| **`OWN-##`** | **Unclear Ownership**   | **Transient** *(Needs Assignment)*             | Ambiguity over which of the 7 subsystems canonically owns a piece of state, logic, or enforcement. | Prevents duplicate or missing requirements across subsystem passes. Resolved by assigning canonical ownership (often bundled into an **`RFC-###` / `ADR-###`**) so one subsystem writes the `REQ-###` and others use `[CONTRACT-STUB]`. |

- **Inputs (Temporary Triage Queues):** `SD-##`, `CF-##`, `BD-##`, and `OWN-##` exist solely to **hold `Undecided` blockers** while you convert `docs/discovery/` into `docs/requirements/`. Your goal before Phase 3 is to burn all four down to zero.
- **Outputs (Permanent Scope Anchors):** Every resolved item terminates in either **`CD-##`** (ship it in release), **`DF-##`** (cut it from release), or an **`ADR-###`** (architectural rule governing how release is built).

## Why Your Current Document Feels Overwhelming (And How to Fix It)

Your taxonomy (`CD`, `DF`, `SD`, `CF`, `BD`, `OWN`) is actually a very clean **triage pipeline** for turning messy discovery notes into frozen requirements—it only feels heavy right now because **states and views are blurred together**:

### Treat `SD`, `CF`, `BD`, and `OWN` as Transient States, Not Permanent Labels

Notice how your codes naturally fall into two buckets:

- **Terminal States (Frozen):** `CD-##` (In Scope) and `DF-##` (Out of Scope). Once an item lives here.
- **Transient Triage Queues (Temporary):** `SD-##`, `CF-##`, `BD-##`, `OWN-##`. Their entire job is to be **burned down to zero** before you lock release scope:
  - Resolving an **`SD-##`** (Product Owner sign-off) promotes it to either **`CD-##`** or **`DF-##`**.
  - Resolving a **`CF-##`** (Conflicting discovery notes) reconciles the notes into a single **`CD-##`** (or escalates to an **`SD-##`** if it's a product call).
  - Resolving a **`BD-##`** or **`OWN-##`** produces an **`ADR-###`** (which locks the boundary/ownership) and updates the affected requirements.

### Fix C: Why Section 2 (`CD-##`) Only Has 16 Items vs. Section 3 (`Proposed Launch`)

That split actually makes total sense if you frame it by **authority**:

- **Section 2 (`CD-##`) = Non-Negotiable Anchors:** High-level mandates from kickoff or unanimous discovery (e.g., *"Must run as a Backstage plugin," "Must use Temporal for workflow durability"*). You shouldn't list 150 micro-features here; 15–25 coarse-grained pillars is normal.
- **Section 3 (`Proposed Launch`) = Derived Capabilities:** Concrete subsystem capabilities that *implement* those 16 pillars. A capability in Section 3 is "Proposed" until the release scope doc itself is signed off, at which point the whole capability map becomes the baseline v1 spec.

### Suggested Workflow for Burning Down Your Current Backlog

To get unstuck on the unresolved items you're working through right now:

1. **Collapse Multi-Label Items to a Primary Blocker:** If an item has `CF` + `OWN` + `BD`, pick the **root blocker** first. Usually `CF` (conflicting facts) must be resolved before `OWN` (who owns it), which then produces the `BD` / `ADR`.
2. **Batch `SD-##` Items for a Single PO Review:** Strip out architectural jargon from `SD-##` items and present them to your product owner as binary v1/v2 choices (`CD` vs. `DF`).
3. **Promote `BD-##` + `OWN-##` Clusters into Single ADRs:** You don't need one ADR per `BD-##` code. One well-scoped ADR (e.g., *`ADR-004: Centralized Redaction Engine & Seam Enforcement Contract`*) can cleanly close out multiple `BD-##`, `OWN-##`, and `CF-##` items in one shot.

## Handling Unresolved Items in Release Scope Section 3 Capability Map

Triage your 35–70 unresolved items into **three distinct buckets**—only the third bucket belongs in `docs/rfc/`:

### Bucket 1: Product Scope & Priority Calls (`SD-##` → PO Decision, No RFC)

If the question is *"Should release support X?"* or *"Which option does the business want?"* (e.g., whether release supports Bitbucket alongside GitHub, or whether human-in-the-loop approval timeouts fail-closed or auto-approve), **it is a Product Owner decision, not an RFC.**

- **Action:** Keep it as a 2-line question in `RELEASE-SCOPE.md` §5 (`SD-##`), batch them together, and get a yes/no sign-off (`CD-##` vs. `DF-##`).

### Bucket 2: Simple Note Reconciliations & Local Choices (`CF-##` / Minor `OWN-##` → Direct `REQ-###`, No RFC)

If two discovery notes conflict on a minor detail (e.g., one note says default retry count is 3 and another says 5) or a boundary choice is obvious and low-risk once you look at it, **just make the call during your `SUBSYSTEM` pass.**

- **Action:** Write the `REQ-###` with `Scope: Launch` + `Scope Basis: Proposed`, and record why you resolved the conflict in the requirement's **Notes** field (and close the `CF-##`).

### Bucket 3: RFC - True Architectural Boundaries (`BD-##` + Multi-Subsystem `OWN-##` → Bundled `RFC-###`)

Only escalate to `docs/rfc/RFC-###` when the unresolved item crosses subsystem boundaries, carries high cost of reversal, or has competing technical designs (like our Redaction Engine or Dynamic Token Allocator discussions).

- **Crucial Tip — Bundle Related Items:** You will likely find that **3 or 4 unresolved items in a subsystem are really symptoms of the same underlying architectural question**. Group those 3–4 items into **one cohesive `RFC-###`** rather than writing four separate RFCs. Across all 7 subsystems, **8 to 15 total RFCs** is a healthy, manageable target—not 50.
- **Layers have open trade-offs, competing options, or shared data structures that need design work?** → **Write one cross-cutting `RFC-0xx`** to hammer out the shared contract, resolve the open questions, and hand clean specs off to each subsystem.

## Opus 5.5 Advice for Next Steps: RFC and REQ

**Some adjustments:**

- **Group RFCs by decision, not by capability item.** `RELEASE-SCOPE.md` has about 167 capability items, and a per-item pass will produce too many RFCs. Have the generation pass propose groupings in chat first (open decision → capability items → BD/CF/OWN/SD codes) and approve the list before any files are written. Your own target of 8–15 RFCs is right.

- **Keep capability IDs stable during cleanup.** The analysis files already cite these IDs about 490 times. Renumbering would break all of those links.

- **Resolve SD items in dependency order.** SD-01 (tenancy) blocks everything. Some resolutions also close other items:

  - SD-03 supplies the resolved Mem0 launch input to CF-06 and BD-02; CF-06 is separately resolved by ADR-002 / RFC-500, while BD-02 remains open for the rest of the state lifecycle.
  - SD-02 → CF-01 and BD-04.

  A quick PO batch of the scope decisions before deep RFC work will remove or shrink several RFCs.

- **Put the two paragraphs at section level, not in every REQ's Notes.** One capability usually becomes several REQs, so copying the same paragraphs into each REQ duplicates them, and the copies drift apart. Instead, put the paragraphs once as the intro to the `### 2.x` section for that capability, and have each REQ's Notes cite the capability ID. You'd need to adjust authoring rule 7 in `00-INDEX.md` to match.

### 2. How to process the analysis files

Write directly into a single consolidated file, one analysis file at a time. Rewriting all 8 first isn't worth it, for two reasons:

- **Several are already mapped.** These counts are distinct capability IDs cited in each file:

| File                                 | Distinct IDs |
| ------------------------------------ | ------------ |
| `ANALYSIS_OPEN_WEBUI.md`             | 81           |
| `ANALYSIS_LIBRECHAT.md`              | 61           |
| `ANALYSIS_ANYTHING_LLM.md`           | 33           |
| Copilot Chat and both OpenClaw files | 0            |

- The OpenClaw files are small: 9 and 64 lines.
- **De-duplicating as you go is easier.** Each later file merges into existing entries and adds "also seen in X", instead of a separate dedup pass over 8 intermediate files.

Suggestions for the consolidated file:

- **Structure:** subsystem (01–07) → capability ID → findings.
- **Tag each finding with:**
  - its source file(s);
  - a disposition: overlap, refinement, new capability, new product question, or reject.
- **Add an "Unmapped / possible new capability" section per subsystem.** Findings with no matching capability are the most valuable ones, and a capability-ID-only structure would hide them.
- **Keep the "Check:" scenarios.** Several analyses (LibreChat's, at least) have race and failure checks that map almost directly to REQ verification scenarios.
- **Processing order:** start with Open WebUI to build the skeleton (it's the largest at 2,355 lines and best mapped; give it its own sessions or chunks). Then do LibreChat, AnythingLLM, and finally the unmapped files.
- **Optional:** `AGENT_COMMON_DESIGN_FLAWS.md` and `AGENT_EVALS.md` look like they belong in the same pass.

### 3. Findings into discovery before the RFCs are resolved?

Yes, before the requirements passes. That's necessary: Source Coverage Tables only cover headings in the discovery files, so findings left in a side file won't reach the requirements.

The timing that matters more is reviewing the findings before you resolve the related RFCs. Some of them bear directly on decisions you'll be making. For example, LibreChat §12.1–12.2 (receipt states for steering and recovering background responses) feeds CF-08/BD-06 and the run lifecycle, and its memory findings feed SD-03/BD-02.

I'd do it in this order:

1. Run the RFC generation pass and clean up release scope.
2. Consolidate the analyses.
3. Review the findings and route each one:
   - affects an open RFC → add it to that RFC as an input;
   - raises a scope question → new SD item;
   - new capability → new item in the capability map;
   - contract detail → the matching discovery file, marked as coming from that analysis.
4. Resolve the SDs and RFCs, then promote them to ADRs or delete them.
5. Run the subsystem passes.

If a finding in discovery later conflicts with an ADR, that's fine, because ADRs are already binding over discovery.

### Other observations

**Some decisions are better settled with a code spike than an RFC.** Fluent API type inference across `.addStep()`/`.addChoice()`, and the Temporal determinism boundary, are easier to settle with a throwaway prototype than in prose. A small spike before the ADR would keep the planning phase from producing decisions the type system later rejects.

**Watch the planning overhead.** There are six code types, RFCs, ADRs, a 167-item map and 7 requirements files. That's a lot of planning machinery. Timeboxing each RFC, and accepting "good enough, reversible" decisions as REQ notes instead of ADRs, will keep you moving.

### Model recommendation

For drafting, I’d use **Claude Opus 5.5**, if it’s available in your Copilot model picker; otherwise, choose the strongest reasoning/long-context model available. Use a *different* strong model for an independent critique—**GPT-6.2**, if available. The second pass is valuable for catching missing dependencies and duplicate ownership, not for creating parallel versions of the same RFC.

## Proposed RFC Groupings

I reviewed the unresolved sections of `RELEASE-SCOPE.md`, using the decision-first, scope-vs-architecture guidance in `PLANNING.md`. The `RFC registry` and `ADR index` currently show no entries to reuse. **These are proposed groupings only:** I have not allocated RFC IDs, changed files, or treated any proposal as approved.

### Capability-map overlap

In the previous mapping, these items appeared under more than one candidate. Group numbers refer to the 13 candidates above.

| Capability-map ID | Candidate groupings |
| --- | --- |
| `3.1.PL-01` | 2 execution/failure; 3 worker topology; 6 capability governance |
| `3.1.PL-07` | 2 execution/failure; 8 FinOps |
| `3.2.PL-01` | 2 execution/failure; 3 worker topology |
| `3.2.PL-10` | 2 execution/failure; 6 capability governance |
| `3.2.UR-01` | 3 worker topology; 5 state/memory |
| `3.4.PL-02` | 4 identity; 6 capability governance; 7 redaction |
| `3.5.PL-07` | 4 identity; 5 state/memory |
| `3.6.PL-07` | 4 identity; 6 capability governance |
| `3.7.PL-06` | 4 identity; 6 capability governance |
| `3.6.PL-02` | 7 redaction; 9 stream protocol |
| `3.7.PL-15` | 2 execution/failure; ~~11 sandbox/isolation~~ (dropped — ADR-011) |
| `3.4.UR-08` | 10 reconciliation; ~~11 sandbox/isolation~~ (dropped — ADR-011; linked exclusively to SD-06) |

These aren’t necessarily errors: several map items intentionally span boundaries. To keep RFCs from claiming the same contract twice, I’d name a **primary owner** and make other RFCs record dependencies. For example, let the stream RFC own event framing and replay, while the redaction RFC owns payload treatment; let the execution RFC own retry / idempotency semantics, while governance specifies when approval is required.

### Core architectural candidates

1. **RFC-001: Portable core and controlled middleware.** Define which contracts stay free of Backstage, Temporal, and AI SDK dependencies, and which lifecycle middleware/interceptors are allowed without creating custom tracing hooks. That boundary affects several subsystems and extension APIs, so it merits one RFC.
   **Related:** **BD-08** (Framework-agnostic core boundary), **BD-11** (Extension and middleware model), **CF-04** (Lifecycle hooks vs. tracing-hook ban); **SD-12** (Langfuse as required dependency) is a separate Langfuse scope call.
   **Capability map:** 3.1.UR-06, 3.3.UR-07, 3.6.PL-12, 3.7.PL-17, 3.7.UR-02.
   **Subsystems / discovery:** 01, 02, 03, 06, 07; `01 §Three-Tier Monorepo Package Split`, `06 §No Custom APM/Tracing Extension Points`, `07 §Zero-Framework Core Package Boundary`.
   **Dependencies:** Respect confirmed CD-09; resolve whether Langfuse ships separately. Keep package-name cleanup (CF-12) out of this RFC.

2. **RFC-002 (Resolved via ADR-014): Determinism, retries, and resilience.** Coordinate replay-safe workflow code, Activity retry behavior, idempotency and uncertain external outcomes with model/tool cooldowns, circuit breakers, and error classification. These overlap in the failure contract; splitting them risks contradictory retry rules.
   **Related:** **BD-01** (resolved), **BD-10** (resolved), **CF-03** (resolved), **OWN-10** (resolved).
   **Capability map:** 3.1.PL-01 / 02 / 07; 3.2.PL-01 / 08 / 09 / 10; 3.3.UR-02; 3.4.PL-07; 3.7.PL-15.
   **Subsystems / discovery:** 01, 02, 03, 04, 07; `02 §Temporal Execution Authority and Production Safeguards`, `04 §Distributed Capability Circuit Breakers`, `07 §Lightweight Local Cooldowns`.
   **Dependencies:** Coordinate with worker topology and identity decisions; the budget ledger should consume the resulting retry/settlement contract rather than be folded into this RFC.

3. **RFC-200: Worker and control-plane topology.** Resolve embedded versus dedicated workers and how Graph IR, handler code, and worker context cross the process boundary. This changes deployment, scaling, and failure isolation across subsystems.
   **Related:** **BD-04** (Control-plane / worker deployment boundary), **CF-01** (Worker placement), **SD-02** (Temporal Worker Topology).
   **Capability map:** 3.1.PL-01; 3.2.PL-01/13/16, 3.2.UR-01; 3.6.PL-01/09.1; 3.7.PL-11.
   **Subsystems / discovery:** 01, 02, 06, 07; `02 §Temporal Worker Deployment Topologies`, `06 §Control-Plane Isolation & Worker Mode Configuration`, `06 §Headless Control-Plane vs. Worker Pod Separation`.
   **Dependencies:** PO resolves SD-02 first; the chosen topology informs identity propagation and run-state design.

4. **RFC-201: Tenant / principal identity and credential delegation.** Define what identity context may cross Temporal, how fresh scoped credentials are obtained, and how revocation and KMS-backed credential storage fit the boundary. This is a security-sensitive contract used by several subsystems.
   **Related:** **BD-05** (Identity and tenant context across Temporal), **OWN-12** (Tenant / principal propagation), **CF-05** (Secret storage / KMS — resolved by [ADR-015](./adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)), **SD-01** (Tenancy Model), **SD-08** (Token Broker day-one scope — resolved by [ADR-015](./adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)).
   **Capability map:** 3.1.PL-06; 3.2.PL-17; 3.4.PL-02/08; 3.5.PL-07; 3.6.PL-07/20 and UR-07; 3.7.PL-06/12.
   **Subsystems / discovery:** 02, 04, 05, 06, 07; `04 §Open Architectural Decisions`, `02 §Decoupled Worker Interceptors: Context Propagation`, and 06’s Backstage auth-provider delegation section.
   **Dependencies:** SD-01 must be answered first; SD-08 is resolved by [ADR-015](./adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md) (GitHub and Atlassian `user`-standing adapters at launch; `ephemeral-interactive` default custody). Do not confuse this with the separate policy-authority decision.

5. **RFC-501 (Resolved via ADR-006): Execution state, resume, and memory lifecycle.** It defines Temporal as the sole execution/resume authority, the `RunStore` hybrid per-column ownership model, the retirement of `CheckpointStore` in favor of the `.checkpoint(name, data?)` milestone primitive, the `ArtifactSink` / `ArtifactRef` claim-check envelope (consumed by RFC-500; no separate Blob/Artifact RFC), PostgreSQL as the durable system of record with Redis confined to ephemeral caching, the orthogonal memory taxonomy, tiered Mem0 provenance write-gates, Temporal-backed asynchronous erasure, the upcaster registry, and retention sweepers. SD-14's WORM/audit-archival dimension is explicitly deferred to Proposed RFC #7. Vector storage was not reopened: CF-06 is separately resolved by ADR-002 and RFC-500, whose `@vectorstores` contract this RFC consumes.
   **Related:** **BD-02** (resolved), **OWN-01** (resolved), **CF-06** (Vector backend — resolved via [ADR-002](./adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](./rfc/RFC-500-vector-stores-and-large-output-inspection.md)), **CF-11** (resolved), **SD-03** (Mem0 dependency — consumed as resolved), **CF-07** (resolved), `3.5.UR-03`, `3.5.UR-04`, `3.2.UR-01` (checkpoint-authority half).
   **Capability map:** 3.2.PL-12/UR-01; 3.5.PL-01/02/04/07/09/11/12 and UR-01/02/04; 3.6.PL-08/19.
   **Subsystems / discovery:** 02, 05, 06; `02 §Temporal Execution Authority`, `05 §Decoupled Runtime Persistence Contracts`, `05 §Converged Storage Substrate`, `05 §Mem0 Integration Architecture`.
   **Dependencies:** Tenancy (`ADR-001` / `RFC-201`), `SD-03`, and the vector boundary (`ADR-002` / `RFC-500`) are resolved. This upcoming Proposed RFC #5 explicitly owns the `ArtifactStore` / blob-reference envelope consumed by large-output inspection and oversized checkpoints, including claim-check persistence, issue/resolution, TTL/retention, thresholds, and cleanup; no separate Blob/Artifact RFC is needed. `SD-17`’s remaining advanced memory features (promotion, consolidation workflows, learned defaults) are separate product calls, not implied by choosing a state architecture.

6. **RFC-400 (Resolved via ADR-007): Capability governance, effects, and delegated authority.** It establishes the orthogonal `CapabilityDescriptor` side-effect/risk classification (effect × reversibility × mode × riskFloor × standing × slotProvenance × dataClass × trustTier), the central-first layered policy cascade behind a pluggable `PolicyEvaluator` seam (SD-13 resolved: central platform policy authority; CF-13 resolved: native PermissionsService + app-config at launch, external engines pluggable post-launch), top-of-cascade kill switches, two-phase `stage`/`commit`/`compensate` with declarative idempotency, dry-run fallback badges, SHA-256 approval payload binding, single-responder HITL settlement with separation of duties, and monotonic child-run authority narrowing (OWN-06 authority/security portion). Multi-approver quorum chains are deferred as DF-09; budget roll-up is resolved by [ADR-009](./adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./rfc/RFC-005-budgets-and-finops-accounting.md).
   **Related:** **BD-07** (resolved), **CF-09** (resolved), **CF-13** (resolved), **SD-13** (resolved), **OWN-04** (resolved), and the authority / security portion of **OWN-06** (resolved; lifecycle and budget roll-up resolved by [ADR-009](./adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./rfc/RFC-005-budgets-and-finops-accounting.md)).
   **Capability map:** 3.1.PL-01/03/09; 3.2.PL-03/06/10; 3.4.PL-01/02/05/06/09 and UR-01; 3.6.PL-03/07; 3.7.PL-05/06/07.
   **Subsystems / discovery:** 01, 02, 03, 04, 06, 07; `04 §Three-Tier Capability Side-Effect Risk Classification`, `04 §Layered Capability Policy Resolution Cascade`, `06 §Dynamic Enterprise Policy`, `07 §Shift-Left Policy-as-Code`.
   **Dependencies:** Identity/tenant contract first; answer SD-13 as a PO decision about launch authority before settling implementation details. Keep child-run lifecycle and budget roll-up tied to OWN-06/FinOps rather than expanding this into a general orchestration rewrite.

7. **RFC-004 (Resolved via ADR-008): Shared redaction policy and boundary enforcement.** It settles reversibility (irreversible-only V1 redaction; `EPHEMERAL_TOKENIZE` deferred as DF-10 with the mode seam and placeholder grammar preserved), the hybrid architecture (one central `RedactionEngine` owned by subsystem 07 plus five thin boundary adapters: `CapabilityGateway`, `ModelExecutor`, pre-persistence/embedding, `EventBroker` SSE, and OTel `SpanProcessor`), the launch compliance posture ("Designed-For Regulated Deployments" — operationally complete, policy-configurable controls with no formal certification claims), and the policy-driven WORM `AuditLogSink` pipeline (two acknowledgment states: `durably_recorded` vs. `worm_protected`). DSSE attestation (DF-11), automated PITR/DR drill orchestration (DF-12), and customer-managed BYOK key-rotation workflows (DF-13) are deferred with seams preserved.
   **Related:** **BD-09** (resolved), **CF-02** (resolved), **OWN-03** (resolved), **SD-14** (resolved).
   **Capability map:** 3.3.PL-05; 3.4.PL-02; 3.5.PL-10; 3.6.PL-02/11; 3.7.PL-04/13.
   **Subsystems / discovery:** 02, 03, 04, 05, 06, 07; `03 §Reversible PII / PHI Tokenization Proxy`, `04 §CapabilityGateway Post-Execution Output Redaction Gate`, `05 §Pre-Persistence Vector & Checkpoint Redaction Gate`, `07 §Irreversible Egress Redaction`.
   **Dependencies:** Consider data-class / compliance choices under SD-14. The selected “Model response → runtime” item belongs here as an ingress/classification/routing stage—not a separate RFC or duplicate redaction engine.

8. **RFC-005 (Resolved via ADR-009): Budgets and FinOps accounting.** It defines the decimal-safe currency-aware `Money` value object (integer micro-units, ISO 4217 currency; no IEEE-754) with same-currency V1 enforcement (`FINOPS_CURRENCY_MISMATCH`) and the deferred `ExchangeRateProvider` FX seam (DF-14); the two-phase `reserve` / `settle` protocol keyed by `(tenantId, workflowId, runId, stepId, logicalAttemptId)` and idempotent across Temporal retries; execution-time rate-card metering with immutable `rateCardVersion` snapshots versus the query-time simulated `repriceWithCurrentRates` mode; explicit `UNKNOWN` usage accounting (never coerced to zero) with the `maxUnknownCallsPerRun` cap; four hard run-limit dimensions (spend, tokens, steps, wall-clock) with warning thresholds and mid-stream `AbortSignal` cutoff; and hierarchical child-workflow budget sub-allocation (`reservedFromParent`) with roll-up to `rootRunId` (OWN-06 budget portion). SD-20 (online evaluations) remains a separate scope decision.
   **Related:** **OWN-02** (resolved), **OWN-06** (budget roll-up & child lifecycle portion — resolved; authority/security portion resolved by [ADR-007](./adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](./rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)); consumed resolved inputs from **BD-01** ([RFC-002](./rfc/RFC-002-determinism-retries-and-resilience.md) §2.9 settlement record), **BD-02** ([ADR-006](./adr/ADR-006-state-resume-and-memory-lifecycle.md) / RFC-501), and **BD-05** ([RFC-201](./rfc/RFC-201-identity-and-tenant-context.md)). Adds **DF-14** (multi-currency FX conversion).
   **Capability map:** 3.1.PL-07; 3.2.PL-06/14; 3.3.PL-03/04; 3.6.PL-10/11; 3.7.PL-08/09.
   **Subsystems / discovery:** 01, 02, 03, 05, 06, 07; `01 §.configureFinOps(config)`, `02 §Idempotent FinOps Ledger Activity Execution`, `05 §FinOps Ledger Persistence`, `07 §Immutable Multi-Tenant FinOps Accounting Ledger`.
   **Dependencies:** Retry semantics (RFC-002), tenant identity (RFC-201 / ADR-001), and state/storage decisions (ADR-006 / RFC-501) are consumed as resolved. SD-20 (online evaluations) is a separate scope decision.

9. **RFC-006 (Resolved via ADR-010): Canonical run-event and stream protocol.** It settles the versioned, Zod-validated `AgentStreamPart` discriminated-union SSE wire protocol (rejecting the raw AI SDK UI Message Stream Protocol on the wire and absorbing `AgentEvent` v2 structured-error semantics as typed `run.error` / `usage.recorded` variants), the PostgreSQL `run_events` durable log with strictly monotonic per-`runId` `seq` plus ephemeral composite-cursor (`<baseSeq>.<deltaIndex>`) deltas over best-effort Redis/in-memory fan-out (per ADR-006 / RFC-501), race-free `Last-Event-ID` replay-to-live with subscribe-first buffering and anti-IDOR authorization, typed in-stream errors carrying stable codes (including `FINOPS_*`), and the mandatory ADR-008 `EventBroker` redaction gate before serialization.
   **Related:** **BD-06** (resolved), **CF-08** (resolved); closes `3.6.UR-01`.
   **Capability map:** 3.3.PL-16, 3.6.PL-02.
   **Subsystems / discovery:** 02, 03, 05, 06, 07; `02 §Monotonic Event Cursors for Gapless Replay-to-Live Streaming`, `06 §SSE Asynchronous Error Propagation`, `03 §Mapping AI SDK 7 Stream Events`, `06 §Typed Discriminated-Union SSE Protocol`.
   **Dependencies:** Run-state/event persistence (ADR-006 / RFC-501) and redaction (ADR-008 / RFC-004) contracts are consumed as resolved.

### Conditional candidates—only after scope decisions

10. **~~Goal-reconciliation architecture, if SD-06 is Launch~~ — Resolved (SD-06 resolved as Launch; registered as [RFC-007](./rfc/RFC-007-goal-reconciliation-architecture.md), accepted → [ADR-012](./adr/ADR-012-opt-in-goal-reconciliation-architecture.md)).** SD-06 is resolved as a narrow, opt-in first slice at launch: the `.withGoalReconciliation()` wrapper over ordinary fluent workflows with one serial repair entry, immutable SHA-256-digested `GoalRevision`s approved via the control plane and verified by the Temporal admission gate, predicate providers as approved typed adapters over existing capabilities (no third extension point in V1), the Temporal outer loop as sole loop owner (stop-hook repair disabled), separated budget caps and deterministic stuck detection with the honest stop taxonomy, ADR-011 delegated-runner grader isolation, and strict verification/publication separation. Parallel repairs / distributed leases and fencing tokens are deferred as DF-15; policy auto-approved revisions and recurring autonomous goals as DF-16; the preregistered pre-scale comparative evaluation gate is locked in RFC-007 while SD-20 (online evaluations) remains a separate open scope decision. The grouping number 10 is retained without reassignment.
       **Related:** **SD-06** (resolved → [ADR-012](./adr/ADR-012-opt-in-goal-reconciliation-architecture.md) / [RFC-007](./rfc/RFC-007-goal-reconciliation-architecture.md)).
       **Capability map:** 3.1.UR-02, 3.2.UR-04, 3.4.UR-08, 3.6.UR-08 (resolved); 3.7.UR-06 (pre-scale comparative gate portion locked; SD-20 separate).
       **Subsystems / discovery:** 01–07; see `RELEASE-SCOPE.md §5.1` for its detailed source-heading map.
       **Dependencies:** All consumed as resolved: execution (RFC-002), state (ADR-006 / RFC-501), identity (RFC-201), governance (ADR-007 / RFC-400), budgets (ADR-009 / RFC-005), and grader isolation (ADR-011, resolved SD-11).

11. **~~Sandbox and verification isolation~~ — Dropped / Out of Scope (SD-11 resolved by [ADR-011](./adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md)).** SD-11 is resolved as Explicitly Out of Scope for WASM plugin sandboxing and platform-managed microVMs: third-party workflow and driver authors distribute capabilities as standard Backstage plugins/packages installed and vetted by the deploying organization, and command/build/test execution delegates to standard hardened containers or organization-approved isolated CI/execution runners with an immutable `EnvironmentProfile` — never a platform-built WASM host runtime (`OOS-10`) or Firecracker/gVisor microVM fleet (`OOS-11`). Grader/verifier isolation for SD-06 consumes that delegation contract and needs no shared isolation RFC. No RFC is drafted for this excluded scope; the grouping number 11 is retained without reassignment.
      **Related:** **SD-11** (resolved → [ADR-011](./adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md); retires `DF-03`; §9 `OOS-10` / `OOS-11`).
      **Capability map:** 3.4.UR-07 (resolved — sandbox depth excluded, candidate workspaces delegated), 3.4.UR-08 (exclusively SD-06 / grouping 10), 3.7.PL-15 (conformance/egress-hygiene tests only, not a sandbox boundary).
      **Subsystems / discovery:** 02, 04, 07; `04 §Open Architectural Decisions—Third-Party Driver Distribution`, `07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing` (degraded-isolation auditing survives as an evidence obligation under ADR-011).
      **Dependencies:** None; closed by ADR-011 on top of resolved SD-02 / RFC-200 worker topology and the ADR-004 skill supply-chain gates.

12. **~~Hybrid cloud / local execution~~ — Dropped (SD-10 resolved as Out of Scope).** SD-10 is resolved by [ADR-005](./adr/ADR-005-idp-server-side-execution-boundary.md): the platform is strictly a server-side / cloud-executed orchestration platform, and workstation companion processes, hybrid cloud/local task queues, `local-private` workstation model tiers, and browser automation are permanent non-goals (`RELEASE-SCOPE.md` §9 `OOS-07`–`OOS-09`). No RFC is drafted for this excluded scope; the grouping number 12 is retained without reassignment.
      **Related:** **SD-10** (resolved → [ADR-005](./adr/ADR-005-idp-server-side-execution-boundary.md)).
      **Capability map:** 3.2.UR-02, 3.3.UR-04.1, 3.4.UR-06 (all permanently out of scope).

13. **~~Voice ingress, out-of-process Voice Worker, and barge-in bridging~~ — Resolved (SD-05 resolved as Launch of transport-agnostic extension points and control-plane bridging contracts; registered as [RFC-008](./rfc/RFC-008-voice-ingress-barge-in-and-worker-architecture.md), accepted → [ADR-016](./adr/ADR-016-out-of-process-voice-worker-and-extension-points.md)).** SD-05 is resolved as Launch (V1): dedicated out-of-process Voice Worker deployment (SD-02 / RFC-200 style) hosting both Micdrop and LiveKit adapters, `VoiceProviderExtensionPoint` session handshake/JWT minting, `VoiceClientExtensionPoint` / `useVoiceSession()` progressive UI, `AgentStreamPart` `spokenSummary` SSE bridging, and control-plane redacted `steer`/`abort` Temporal signal dispatch (RFC-002, RFC-004). Concrete first-party Micdrop and LiveKit provider plugins and Voice Worker adapters are deferred as DF-20 / DF-21 (§4). The grouping number 13 is retained without reassignment.
       **Related:** **SD-05** (resolved → [ADR-016](./adr/ADR-016-out-of-process-voice-worker-and-extension-points.md) / [RFC-008](./rfc/RFC-008-voice-ingress-barge-in-and-worker-architecture.md)).
       **Capability map:** 3.2.UR-03, 3.3.UR-03, 3.6.UR-03 (all resolved).
       **Subsystems / discovery:** 02, 03, 06, 07; `02 §Voice-to-Temporal Boundary & Barge-In Signal Bridging`, `03 §Voice Input Pipeline: Two-Step Transcription Before RAG & LLM Execution`, `03 §Voice-Optimized Concise Output Mode`, `06 §Two-Plane Voice Architecture, Sub-Second Barge-In & Visual Offloading`, `06 §Voice Ingress & Turn-Detection Architecture`, `07 §Voice Ingress Security, Compliance & Observability Standards`.
       **Dependencies:** All consumed as resolved: worker topology (SD-02 / RFC-200), identity (RFC-201), governance (RFC-400), redaction (ADR-008 / RFC-004), stream protocol (ADR-010 / RFC-006), and state (ADR-006).
      **Subsystems / discovery:** 02, 03, 04, 07.
      **Dependencies:** None; closed by ADR-005 on top of resolved SD-02 / RFC-200 worker topology.

13. **RFC-003: Skill and capability-pack trust lifecycle.** Define the canonical GitOps skill bundle layout (`SKILL.md`, `scripts/`, `references/`, `assets/`), backend plugin directory convention, immutable Git commit SHA / OCI digest pinning, SHA-256 content-hash discovery and runtime verification, mandatory `SKILL.md` frontmatter metadata, fluent inline one-line prompt fallback, and external org CLI linting/SARIF CI gates. Promoted from conditional to active following resolution of `SD-18` (`ADR-004`).
   **Related:** **SD-18** (Skills supply chain — resolved via `ADR-004`), **OWN-08** (Skills bundles — resolved), **SD-12** / **ADR-003** (OTel `gen_ai.prompt.version` & `langfuse.trace.metadata.skillBundleVersion` stamping).
   **Capability map:** 3.1.UR-03, 3.7.UR-05.
   **Subsystems / discovery:** 01, 03, 04, 05, 07; `04 §Zero-Trust MCP & Skill Supply Chain`, `07 §Agent Capability Pack Supply-Chain Governance`.
   **Dependencies:** `SD-18` (`ADR-004`) and `SD-12` (`ADR-003`) resolved. Requires follow-up implementation of `SKILL.md` linting, immutable-pin checks, and SARIF/JSON reporting in the separate organization CLI repository.

### Direct product-scope decisions and local reconciliations

- **PO scope batch, not RFCs:** Keep the launch yes / no choices in SD-01 - SD-22 with the product owner, per `PLANNING.md’s RFC-mode guidance`. Particularly important before dependent RFC work: SD-01 tenancy; SD-02 topology; SD-03 memory; SD-08 Token Broker; SD-11 sandbox; SD-13 policy authority; SD-14 compliance posture; SD-19 stable surface (resolved 2026-12-04 → [ADR-018](./adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)). SD-17 depends on SD-03. Resolve SD-06 before considering its conditional RFC; SD-10 is resolved as out of scope ([ADR-005](./adr/ADR-005-idp-server-side-execution-boundary.md)) and its conditional RFC #12 is dropped. SD-04 (resolved 2026-12-04) / 05 / 07 / 09 / 12 / 15 / 16 / 18 / 19 (resolved 2026-12-04 → [ADR-018](./adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)) / 20 / 21 / 22 (resolved 2026-12-04) are also launch-scope calls, not architectural decisions by themselves.
- **Direct subsystem reconciliations:** CF-07 appears reconcilable as separate *scope* and *memory-type* axes; CF-10’s category IDs are already settled by CD-16, while category count/provider launch choices belong to SD-07 (resolved — zero bundled vendor drivers; §9 `OOS-14`) and subsystem 04; CF-14 is a naming duplicate to settle in subsystem 03. BD-03 (fluent type inference) is confined to subsystem 01 and is better settled with the compile-pass/compile-fail prototype described in planning than a prose RFC.
- **Do not RFC package names or scope bundles:** CF-12 package naming is not the framework-independent contract in BD-08; CD-03 leaves package boundaries provisional. OWN-05 (audit), OWN-07 (`AgentContext` split), OWN-09 (evaluation ownership), and OWN-11 (schedule ownership) have proposed owner divisions suitable for direct requirements drafting. SD-17 periodic memory features should not be conflated with shared scheduling or turned into a central maintenance-workflow architecture.

### Overlap and recommended order

The clearest duplicate/overlap clusters are: BD-01 with BD-10 and OWN-10 (one failure contract); BD-02 with CF-11 and OWN-01 (one remaining state-lifecycle decision; CF-06's vector-storage portion is resolved separately by ADR-002 / RFC-500); BD-04 with CF-01/SD-02 (one topology decision); BD-07 with CF-09 (one effect taxonomy); BD-06 with CF-08 (one stream contract); BD-09 with CF-02/OWN-03 (one redaction contract); and BD-11 with CF-04 (one middleware/tracing boundary). **Redaction enforcement at several data boundaries is not itself duplication**: use shared policy/detection with destination-specific enforcement. The “Model response → runtime” treatment belongs in the BD-09 grouping above.

Recommended sequence:

1. Batch the PO scope choices first. Start with **SD-01**, then settle the scope inputs that shrink architecture work (SD-02/03/08/11/13/14/19 and any conditional feature choices).
2. Work through **portable core / middleware**, **execution / failure semantics**, **worker topology**, then **tenant/credential identity**; these establish foundational contracts.
3. Resolve **state / memory**, then **capability governance** and **redaction**. Decide FinOps accounting against those contracts, followed by the **event-stream protocol**.
4. Only then take up the conditional RFCs for reconciliation, isolation, or supply-chain distribution if their scope decisions warrant them. The conditional local-execution RFC (#12) is dropped with resolved SD-10 / [ADR-005](./adr/ADR-005-idp-server-side-execution-boundary.md).

### Generating Individual RFCs

Use **one chat per RFC**, working through them sequentially. That keeps each RFC focused while letting later chats check the current RFC registry and avoid duplication. I wouldn’t stay in this chat: it contains broad planning discussion and doc-editing context that each RFC doesn’t need.

```markdown
MODE: RFC
WRITE FILES: YES

You are helping specify AI Crew Suite, a greenfield agentic workflow platform for Backstage. Where older planning notes conflict with the direction below, follow this prompt.

Draft only the following approved RFC:

**<RFC_TITLE>.** <1–3 sentence scope definition explaining the architectural boundary, contract, or trade-off to resolve, and what explicitly stays out of this RFC.>
- **Related:** <BD-##, OWN-##, CF-##, SD-## IDs; note any items that are likely direct reconciliations rather than RFC scope>
- **Capability map:** <Capability map IDs, e.g., 3.2.PL-12/UR-01>
- **Subsystems / discovery:** <Subsystem numbers and specific discovery sections, e.g., 02, 05; `02 §Section Name`>
- **Dependencies:** <Prerequisite decisions/ADRs/RFCs to resolve first, and adjacent product scope calls (`SD-##`) that are separate decisions>


Follow docs/PLANNING.md and the template in docs/rfc/00-RFC-INDEX.md.

Before writing, check the RFC Registry and accepted ADRs for overlap. Read the relevant RELEASE-SCOPE sections and only the discovery sections needed to ground this decision. Keep this RFC cohesive; do not pull in adjacent decisions unless they are necessary to define this contract.

Update only the RFC file, its Registry entry, and the relevant RFC links in RELEASE-SCOPE.md. Do not edit discovery, requirements, ADRs, or unrelated RFCs. Do not treat proposals as approved decisions. Summarize the alternatives, trade-offs, open questions, and dependent requirements clearly; use TBD where requirements IDs have not yet been assigned.

```

## Item Resolution

```markdown
Read `docs/PLANNING.md` and `docs/requirements/RELEASE-SCOPE.md` to understand our current planning state, conventions, and index structure.

### Scope Boundaries

* **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`.
* **Strictly ignore `docs/incoming/`:** Those are raw historical notes already extracted into `docs/discovery/`. Do not list, read, or grep inside `docs/incoming/`.

### Task

Resolve open scope issue **[ISSUE-ID, e.g., SD-01]** across our active planning documentation.

### Locked Decision

[Paste your resolution summary here]

### Execution Rules

1. **Search active docs first:** Search `docs/requirements/`, `docs/discovery/`, and `docs/rfc/` for all occurrences of `[ISSUE-ID]` and related domain terms so no index or dependent file is left out of sync.
2. **Preserve all IDs:** Do **not** renumber any existing `REQ-*`, `SD-*`, or `RFC-*` identifiers—they are cross-referenced across multiple files.
3. **Update affected docs:**
   - Update `[ISSUE-ID]` in `docs/requirements/RELEASE-SCOPE.md` (and `docs/requirements/00-INDEX.md` if status is tracked there) with the locked decision and explicit non-goals.
   - Propagate any required contract updates into the relevant `docs/rfc/` or `docs/discovery/` files.
4. **Report changes:** Summarize every file modified, confirm no IDs were renumbered, and list any upcoming RFCs in `docs/rfc/00-RFC-INDEX.md` that will need to honor this decision.
```

```markdown
### Resolved Item Example — CF-06

CF-06 / `3.5.UR-02` is resolved by [ADR-002](./adr/ADR-002-vector-storage-and-rag-architecture.md)
and [RFC-500](./rfc/RFC-500-vector-stores-and-large-output-inspection.md). The earlier
Mem0-only resolution sketch is superseded.

- Mem0 remains the governed cross-run user/agent memory dependency under SD-03.
- `@vectorstores` owns document RAG, fluent `.vectorSearch()` / `.vectorUpsert()` operations,
  and large-output inspection, with `@vectorstores/postgres` (`pgvector`) as the default launch
  driver and pluggable alternatives.
- Vector operations execute in Temporal Activities and enforce verified `tenantId` isolation.
- Large-output inspection accepts bounded inline text or an opaque `ArtifactRef` and returns
  bounded top-k chunks only. Upcoming Proposed RFC #5 owns `ArtifactStore` / blob claim-check
  persistence, thresholds, TTL/retention, and cleanup; no separate Blob/Artifact RFC is needed.
- Catalog/TechDocs semantic retrieval is `DF-07`; repository/AST/code-graph indexing is `DF-08`;
  semantic tool clustering is `OOS-04`.
```

