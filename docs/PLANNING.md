# Planning

You should **generate structured requirements and architectural decision records (ADRs) first** before attempting an implementation plan.

## Phase 1: Triage & Normalize Raw Notes

Compress your hundreds of pages into clean, structured markdown files inside a temporary `docs/discovery/` folder in your repo.

- **Group by Subsystem:** Split your raw notes into thematic files matching your rough architecture (e.g., `01-fluent-api-dx.md`, etc.).

- **Run Extraction Passes:** The output of the extraction passes goes into `discovery`. Feed one thematic file at a time to Copilot Chat (`@workspace` or `#file`) and ask it to extract only:
  - **Hard Constraints** (things the system *must* or *must not* do).
  - **Failure Modes from v1** (specific bugs, race conditions, or DX friction you encountered).
  - **Open Questions** (unresolved trade-offs in your notes).
- **Verify No Drops:** Have Copilot output a traceability table mapping every paragraph or section of your raw note to a bullet point in the distilled file so you can quickly audit that nothing was skipped.

## Phase 2: Generate Requirements & ADRs (The "Contract" Layer)

Once your notes are distilled into ~20–30 pages of dense, structured context, use Copilot to produce formal artifacts that act as the ground truth for code generation.

- **Write Functional & Non-Functional Requirements (FR / NFRs):** Ask Copilot to generate numbered requirements (`REQ-001`, `REQ-002`) per subsystem. Numbering them allows you to force Copilot to cite requirement IDs later when writing the implementation plan.
- **Lock Down Architectural Decision Records (ADRs):** Create short markdown files in `docs/adr/` for your trickiest boundaries. 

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

For your first SDK pass, I’d let the agent write the requirements draft and propose ADRs in chat:

```markdown
WRITE FILES: YES

Create or update only docs/requirements/01-workflow-authoring-sdk.md.

If you find a decision that needs an ADR, check docs/adr/ for an existing
record. If none covers it, propose a title and filename in chat. Explain
what decision is needed, the main alternatives, and which requirements
depend on it.
```

Start with `MODE: KICKOFF`. For the first drafting chat, switch to `MODE: SUBSYSTEM` and set `PRIMARY` to `docs/discovery/01-workflow-authoring-sdk.md`.

```markdown
MODE: KICKOFF | SUBSYSTEM | ADR_BATCH | AUDIT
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

## MODE: KICKOFF

Create or update ONLY:

- `docs/requirements/00-INDEX.md`
- `docs/requirements/RELEASE-SCOPE.md`
- `docs/adr/00-PROPOSED-ADRS.md`

1. Survey all seven `docs/discovery/` files using headings and targeted
   section reads (do not read all seven files end-to-end). Produce a launch
   capability map grouped by subsystem distinguishing: Confirmed Direction,
   Proposed Launch Scope, Explicit Deferrals, and Unresolved Scope Decisions.
   State explicitly what you did and did not review.
2. Draft `docs/requirements/RELEASE-SCOPE.md` and `docs/requirements/00-INDEX.md`
   (mark both as `Status: Draft`). In `00-INDEX.md`, define:
   - Scope labels (`Launch`, `Deferred`, `Undecided`).
   - The exact Markdown requirement template.
   - Pre-allocated non-overlapping `REQ-###` numeric blocks per subsystem
     (e.g., `REQ-001`–`099` Cross-Cutting, `REQ-100`–`199` Subsystem 01, etc.)
     so parallel passes never collide.
   - The source coverage table format.
3. Initialize `docs/adr/00-PROPOSED-ADRS.md` as an empty staging log with a
   header explaining that subsystem passes append proposed ADRs here, and a
   standard entry template (`RFC-###`, Proposed Slug, Originating Subsystem,
   Context/Decision Needed, Alternatives & Trade-offs, Dependent `REQ-###` IDs).
4. Flag conflicting notes, unclear ownership, and decisions that block
   drafting or alter architectural boundaries. Recommend the optimal order
   for the 7 subsystem passes. Do not generate full requirements yet.

## MODE: SUBSYSTEM

Create or update ONLY:
- The target requirements file specified in PRIMARY (e.g., `docs/requirements/01-workflow-authoring-sdk.md`)
- `docs/adr/00-PROPOSED-ADRS.md` (append new proposals only)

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
4. **RFC Proposals (`docs/rfc/00-RFC-INDEX.md`):** If a requirement depends
   on an unsettled architectural boundary (e.g., Temporal replay vs. Activity
   retries, state/memory ownership, fluent typing at branch joins, or tenant/
   principal context without leaking live Backstage credentials into Temporal
   history):
   - First check `docs/adr/00-ADR-INDEX.md` and `docs/rfc/00-RFC-INDEX.md`.
   - If an existing `ADR-###` already governs the boundary, align the
     requirement with its decision and cite `ADR-###` in its **Links** field.
   - If an existing `RFC-###` already covers the boundary, append your
     dependent `REQ-###` IDs to that RFC's **Dependent REQ IDs** field and
     link `RFC-###` in the affected requirement(s) (marking their scope
     `Undecided` if blocked) instead of creating a duplicate.
   - Otherwise, allocate the next free `RFC-###` ID in your subsystem's block,
     register it in `docs/rfc/00-RFC-INDEX.md`, create
     `docs/rfc/RFC-###-<slug>.md`, and link `RFC-###` in the affected
     requirement(s) (marking their scope `Undecided` if blocked).
5. End the requirements file with a **Source Coverage Table** mapping every
   heading in PRIMARY to: `REQ-###`, `ADR-###`, `RFC-###`, `Duplicate`,
   `Explicitly Deferred`, `Non-Normative Note`, or `Open Question` (with a
   brief rationale for exclusions). Summarize what you wrote and list any
   decisions needed from me in chat.

## MODE: ADR_BATCH

Create or update ONLY:

- `docs/adr/ADR-001-<slug>.md` through `docs/adr/ADR-00N-<slug>.md`
- `docs/adr/00-ADR-INDEX.md` (mark entries as promoted/merged)
- `docs/requirements/*.md` (ONLY to replace `RFC-###` references with `ADR-###` IDs)

1. Read `docs/adr/00-PROPOSED-ADRS.md` and all referenced `REQ-###` items
   across `docs/requirements/*.md`.
2. Consolidate overlapping proposals into single, clean architectural
   decisions.
3. For each consolidated decision, write a short, focused ADR file
   (`docs/adr/ADR-###-<slug>.md`) using the Entry Template in `docs/adr/00-ADR-INDEX.md`.
4. Update `docs/requirements/*.md` to replace `RFC-###` tags with their new
   `ADR-###` links, and summarize any ADRs requiring my explicit sign-off in chat.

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

### Fix A: Separate "Triage Codes" from "Subsystem Views"

Right now, an issue gets tagged with `BD-04`, `OWN-02`, and `CF-07`, and then you copy-paste its growing investigation notes into Section 3's Capability Map.

- **Keep Release Scope's Section 3 (the Capability Map) as a clean inventory table:** Every row should be a 1-line capability (`In Scope`, `Deferred`, or `Blocked by SD-03 / BD-02`). **The plain-English explanation ("What it means & dry-run preview")** → Flows directly into the **`Notes`** field of the resulting `REQ-4xx` requirement(s) in `docs/requirements/04-tool-and-capability-registry.md` (and later becomes the seed for your user-facing Backstage plugin docs in Phase 3).
- **Move long investigative context out of `RELEASE-SCOPE`:** Put deep architectural comparisons (like our redaction engine or token allocator trade-offs) into `RFC-###` drafts, and have `BD-##` / `OWN-##` simply link to them.

### Fix B: Treat `SD`, `CF`, `BD`, and `OWN` as Transient States, Not Permanent Labels

Notice how your codes naturally fall into two buckets:

- **Terminal States (Frozen):** `CD-##` (In Scope) and `DF-##` (Out of Scope). Once resolved, an item lives here.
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

### Bucket 3: True Architectural Boundaries (`BD-##` + Multi-Subsystem `OWN-##` → Bundled `RFC-###`)

Only escalate to `docs/rfc/RFC-###` when the unresolved item crosses subsystem boundaries, carries high cost of reversal, or has competing technical designs (like our Redaction Engine or Dynamic Token Allocator discussions).

- **Crucial Tip — Bundle Related Items:** You will likely find that **3 or 4 unresolved items in a subsystem are really symptoms of the same underlying architectural question**. Group those 3–4 items into **one cohesive `RFC-###`** rather than writing four separate RFCs. Across all 7 subsystems, **8 to 15 total RFCs** is a healthy, manageable target—not 50.

