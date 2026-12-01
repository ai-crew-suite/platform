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
MODE: KICKOFF | RFC | SUBSYSTEM | ADR_BATCH | AUDIT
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
3. Flag conflicting notes, unclear ownership, and decisions that block
   drafting or alter architectural boundaries. Recommend the optimal order
   for the 7 subsystem passes. Do not generate RFCs or full requirements yet.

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

### Bucket 3: RFC - True Architectural Boundaries (`BD-##` + Multi-Subsystem `OWN-##` → Bundled `RFC-###`)

Only escalate to `docs/rfc/RFC-###` when the unresolved item crosses subsystem boundaries, carries high cost of reversal, or has competing technical designs (like our Redaction Engine or Dynamic Token Allocator discussions).

- **Crucial Tip — Bundle Related Items:** You will likely find that **3 or 4 unresolved items in a subsystem are really symptoms of the same underlying architectural question**. Group those 3–4 items into **one cohesive `RFC-###`** rather than writing four separate RFCs. Across all 7 subsystems, **8 to 15 total RFCs** is a healthy, manageable target—not 50.
- **Layers have open trade-offs, competing options, or shared data structures that need design work?** → **Write one cross-cutting `RFC-0xx`** to hammer out the shared contract, resolve the open questions, and hand clean specs off to each subsystem.

## Opus 5.5 Advice for Next Steps: RFC and REQ

Short answers: (1) Yes, the approach is sound, with a few adjustments. (2) Write directly into one consolidated file. Don't rewrite the 8 files first. (3) Yes, the findings should go into discovery before the requirements passes. But review them before you resolve the RFCs.

### 1. Is the overall approach sound?

Yes. It matches the "Fix A" advice in `PLANNING.md`: the capability map becomes an inventory, the long investigations move into RFCs, and product calls like SD-03 get closed directly. Resolving the RFCs before the subsystem passes is also better than letting each pass open its own RFCs. You'll get far fewer `Undecided` requirements.

**Some adjustments:**

- **Group RFCs by decision, not by capability item.** `RELEASE-SCOPE.md` has about 167 capability items, and a per-item pass will produce too many RFCs. Have the generation pass propose groupings in chat first (open decision → capability items → BD/CF/OWN/SD codes) and approve the list before any files are written. Your own target of 8–15 RFCs is right.

- **Snapshot the annotated file before pruning.** It's 8,582 lines, and most of the reasoning is in your notes. Git history technically keeps it, but a named, frozen copy (`_`-prefixed, like your other archived notes) is much easier for you and later LLM passes to find. This matters most for items you close without an RFC.

- **Keep capability IDs stable during cleanup.** The analysis files already cite these IDs about 490 times. Renumbering would break all of those links.

- **Resolve SD items in dependency order.** SD-01 (tenancy) blocks everything. Some resolutions also close other items:

  - SD-03 → CF-06 and BD-02.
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
| `3.7.PL-15` | 2 execution/failure; 11 sandbox/isolation |
| `3.4.UR-08` | 10 reconciliation; 11 sandbox/isolation |

These aren’t necessarily errors: several map items intentionally span boundaries. To keep RFCs from claiming the same contract twice, I’d name a **primary owner** and make other RFCs record dependencies. For example, let the stream RFC own event framing and replay, while the redaction RFC owns payload treatment; let the execution RFC own retry / idempotency semantics, while governance specifies when approval is required.

The attached `ANALYSIS_ANYTHING_LLM.md` reinforces that distinction: durable run outcome is not the same contract as stream delivery, and spend estimates are not the same as authoritative budget accounting. It also suggests adding **`3.3.PL-02`** to the governance discussion for model eligibility and routing policy; identity and redaction should constrain that contract, not duplicate it.

“Primary owner” means **the RFC that defines a particular shared contract**—not the RFC that owns the whole capability-map item. A capability can involve several contracts. It’s fine for its ID to appear in multiple RFCs as long as each RFC says which part it decides and which parts it relies on.

### Example: the SSE run stream

`3.6.PL-02` combines authentication, anti-IDOR checks, replay cursors, and structured errors. Those are related, but they are not one architectural decision:

- **Stream protocol RFC:** decides event shapes, ordering, sequence IDs, reconnect/replay behavior, and what happens when replay has a gap.
- **Identity RFC:** decides who may subscribe or reconnect, and how tenant/run authorization is checked.
- **Redaction RFC:** decides how event payloads are screened or transformed before they are sent.
- **Run-state RFC:** defines which durable run outcome the stream reports; the stream is not itself the source of truth.
- **Error-contract RFC:** supplies the canonical error codes; the stream decides how to carry them.

So each RFC can cite `3.6.PL-02`, while stating its scope. The stream RFC might say: *“This RFC owns framing and replay. It consumes authorization, redaction, run status, and error-code contracts from their respective RFCs; it does not redefine them.”*

That matches the distinction in `ANALYSIS_ANYTHING_LLM.md`: partial text arriving over a stream does not prove a run completed, and reconnecting concerns replay—not execution authority.

**Correction to my previous mapping:** I listed `3.6.PL-02` under stream and redaction, but because its text also explicitly includes authentication and anti-IDOR, it should reference the identity RFC too. That’s a legitimate cross-reference, not a reason to make the stream RFC decide authorization.

### Example: approvals versus retrying writes

`3.4.PL-05` covers approval policy; `3.4.PL-07` covers idempotency and uncertain write outcomes.

- **Governance RFC:** decides *whether* an action needs approval, what the approver is approving, and whether a modified action needs fresh approval.
- **Execution/failure RFC:** decides how retries use idempotency keys and how the system checks whether a write already happened before retrying.

For example, if an approved action changes, governance requires approval for the changed action. If an Activity times out after sending the original write, execution checks its outcome before retrying. Neither RFC needs to redefine the other’s contract.

### How to capture this in practice

Keep the capability IDs unchanged. In each RFC, list the IDs it touches and briefly mark its responsibility—**owns**, **consumes**, or **constrains**. For a capability that spans contracts, multiple RFC links are appropriate; the key is to avoid two RFCs independently defining the same behavior.

Your analysis also supports this separation: it calls out that metering estimates differ from an authoritative budget ledger (`usage and pricing`) and that approval, standing, and idempotency must work together without becoming the same contract (`prioritized decisions`).

### Core architectural candidates

1. **Portable core and controlled middleware.** Define which contracts stay free of Backstage, Temporal, and AI SDK dependencies, and which lifecycle middleware/interceptors are allowed without creating custom tracing hooks. That boundary affects several subsystems and extension APIs, so it merits one RFC.
   **Related:** BD-08, BD-11, CF-04; SD-12 is a separate Langfuse scope call. **Capability map:** 3.1.UR-06, 3.3.UR-07, 3.6.PL-12, 3.7.PL-17, 3.7.UR-02.
   **Subsystems / discovery:** 01, 02, 03, 06, 07; `01 §Three-Tier Monorepo Package Split`, `06 §No Custom APM/Tracing Extension Points`, `07 §Zero-Framework Core Package Boundary`.
   **Dependencies:** Respect confirmed CD-09; resolve whether Langfuse ships separately. Keep package-name cleanup (CF-12) out of this RFC.

   

2. **Determinism, retries, and resilience.** Coordinate replay-safe workflow code, Activity retry behavior, idempotency and uncertain external outcomes with model/tool cooldowns, circuit breakers, and error classification. These overlap in the failure contract; splitting them risks contradictory retry rules.
   **Related:** BD-01, BD-10, CF-03, OWN-10. **Capability map:** 3.1.PL-01 / 02 / 07; 3.2.PL-01 / 08 / 09 / 10; 3.3.UR-02; 3.4.PL-07; 3.7.PL-15.
   **Subsystems / discovery:** 01, 02, 03, 04, 07; `02 §Temporal Execution Authority and Production Safeguards`, `04 §Distributed Capability Circuit Breakers`, `07 §Lightweight Local Cooldowns`.
   **Dependencies:** Coordinate with worker topology and identity decisions; the budget ledger should consume the resulting retry/settlement contract rather than be folded into this RFC.

   

3. **Worker and control-plane topology.** Resolve embedded versus dedicated workers and how Graph IR, handler code, and worker context cross the process boundary. This changes deployment, scaling, and failure isolation across subsystems.
   **Related:** BD-04, CF-01, SD-02. **Capability map:** 3.1.PL-01; 3.2.PL-01/13/16, 3.2.UR-01; 3.6.PL-01/09.1; 3.7.PL-11.
   **Subsystems / discovery:** 01, 02, 06, 07; `02 §Temporal Worker Deployment Topologies`, `06 §Control-Plane Isolation & Worker Mode Configuration`, `06 §Headless Control-Plane vs. Worker Pod Separation`.
   **Dependencies:** PO resolves SD-02 first; the chosen topology informs identity propagation and run-state design.

   

4. **Tenant / principal identity and credential delegation.** Define what identity context may cross Temporal, how fresh scoped credentials are obtained, and how revocation and KMS-backed credential storage fit the boundary. This is a security-sensitive contract used by several subsystems.
   **Related:** BD-05, OWN-12, CF-05, SD-01, SD-08. **Capability map:** 3.1.PL-06; 3.2.PL-17; 3.4.PL-02/08; 3.5.PL-07; 3.6.PL-07/20 and UR-07; 3.7.PL-06/12.
   **Subsystems / discovery:** 02, 04, 05, 06, 07; `04 §Open Architectural Decisions`, `02 §Decoupled Worker Interceptors: Context Propagation`, and 06’s Backstage auth-provider delegation section.
   **Dependencies:** SD-01 must be answered first; SD-08 narrows the day-one Token Broker/provider and storage requirements. Do not confuse this with the separate policy-authority decision.

   

5. **Execution state, resume, and memory lifecycle.** Define the authority for execution state versus projections, checkpoint/session stores, long-term memory, cache, and vector indexes. The existing conflicts describe one state-lifecycle boundary, not separate RFCs for checkpoints and vector storage.
   **Related:** BD-02, OWN-01, CF-06, CF-11, SD-03; CF-07 is a likely direct reconciliation (see below). **Capability map:** 3.2.PL-12/UR-01; 3.5.PL-01/02/04/07/09/11/12 and UR-01/02/04; 3.6.PL-08/19.
   **Subsystems / discovery:** 02, 05, 06; `02 §Temporal Execution Authority`, `05 §Decoupled Runtime Persistence Contracts`, `05 §Converged Storage Substrate`, `05 §Mem0 Integration Architecture`.
   **Dependencies:** Resolve tenancy and SD-03 first. SD-17’s advanced memory features are separate product calls, not implied by choosing a state architecture.

   

6. **Capability governance, effects, and delegated authority.** Establish how side-effect classification, policy authority, approvals, and child-run authority fit together. A shared contract is warranted because these choices jointly govern whether an action may run, needs approval, or can be delegated.
   **Related:** BD-07, CF-09, CF-13, SD-13, OWN-04, and the authority/security portion of OWN-06. **Capability map:** 3.1.PL-01/03/09; 3.2.PL-03/06/10; 3.4.PL-01/02/05/06/09 and UR-01; 3.6.PL-03/07; 3.7.PL-05/06/07.
   **Subsystems / discovery:** 01, 02, 03, 04, 06, 07; `04 §Three-Tier Capability Side-Effect Risk Classification`, `04 §Layered Capability Policy Resolution Cascade`, `06 §Dynamic Enterprise Policy`, `07 §Shift-Left Policy-as-Code`.
   **Dependencies:** Identity/tenant contract first; answer SD-13 as a PO decision about launch authority before settling implementation details. Keep child-run lifecycle and budget roll-up tied to OWN-06/FinOps rather than expanding this into a general orchestration rewrite.

   

7. **Shared redaction policy and boundary enforcement.** Decide reversibility, shared detection/policy, and destination-specific handling across model calls, capability results, storage, streams, and telemetry. This is one cross-system security contract, not one scanner per boundary.
   **Related:** BD-09, CF-02, OWN-03; SD-14 constrains compliance claims but does not itself choose the design. **Capability map:** 3.3.PL-05; 3.4.PL-02; 3.5.PL-10; 3.6.PL-02/11; 3.7.PL-04/13.
   **Subsystems / discovery:** 02, 03, 04, 05, 06, 07; `03 §Reversible PII / PHI Tokenization Proxy`, `04 §CapabilityGateway Post-Execution Output Redaction Gate`, `05 §Pre-Persistence Vector & Checkpoint Redaction Gate`, `07 §Irreversible Egress Redaction`.
   **Dependencies:** Consider data-class/compliance choices under SD-14. The selected “Model response → runtime” item belongs here as an ingress/classification/routing stage—not a separate RFC or duplicate redaction engine.

   

8. **Budgets and FinOps accounting.** Define logical-run reservation, attribution, unknown usage, idempotent settlement, persistence, and API ownership across the SDK, Temporal, inference, stores, and control plane. OWN-02’s stated duplication risk is a real cross-subsystem accounting contract.
   **Related:** OWN-02; dependencies include BD-01, BD-02, BD-05 and the budget portion of OWN-06. **Capability map:** 3.1.PL-07; 3.2.PL-14; 3.3.PL-03/04; 3.6.PL-10; 3.7.PL-08/09.
   **Subsystems / discovery:** 01, 02, 03, 05, 06, 07; `01 §.configureFinOps(config)`, `02 §Idempotent FinOps Ledger Activity Execution`, `05 §FinOps Ledger Persistence`, `07 §Immutable Multi-Tenant FinOps Accounting Ledger`.
   **Dependencies:** Coordinate with retry semantics, tenant identity, and state/storage decisions. SD-20 (online evaluations) is a separate scope decision.

   

9. **Canonical run-event and stream protocol.** Choose the event schema, cursor/replay persistence, and frontend mapping. CF-08’s wire-format alternatives affect both durable event delivery and UI behavior, so this needs one cross-subsystem contract.
   **Related:** BD-06, CF-08. **Capability map:** 3.3.PL-16, 3.6.PL-02.
   **Subsystems / discovery:** 02, 03, 06; `02 §Monotonic Event Cursors for Gapless Replay-to-Live Streaming`, `06 §SSE Asynchronous Error Propagation`, `03 §Mapping AI SDK 7 Stream Events`, `06 §Typed Discriminated-Union SSE Protocol`.
   **Dependencies:** Run-state/event persistence and redaction contracts should be settled or explicitly stubbed first.

### Conditional candidates—only after scope decisions

10. **Goal-reconciliation architecture, if SD-06 is Launch.** The contract, admission, independent verification, bounded repair loop, stop taxonomy, evidence, and separate publication path cross nearly every subsystem and merit a focused RFC if the feature is in scope.
      **Related:** SD-06; related shared contracts include OWN-01/02/03/04/06/12. **Capability map:** 3.1.UR-02, 3.2.UR-04, 3.4.UR-08, 3.6.UR-08, 3.7.UR-06.
      **Subsystems / discovery:** 01–07; see `RELEASE-SCOPE.md §5.1` for its detailed source-heading map.
      **Dependencies:** PO resolves SD-06 first; it relies on execution, state, identity, governance, and budget contracts. SD-11 (grader isolation) and SD-20 (evaluation gate) may constrain the first slice.

    

11. **Sandbox and verification isolation, if needed for SD-11 or SD-06.** Define the isolation guarantees and degraded-isolation handling for untrusted drivers and independent graders. It is a reusable security boundary, not just a goal-reconciliation implementation detail.
      **Related:** SD-11 and SD-06 item 6. **Capability map:** 3.4.UR-07/08, 3.7.PL-15.
      **Subsystems / discovery:** 02, 04, 07; `04 §Open Architectural Decisions—Third-Party Driver Distribution`, `07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing`.
      **Dependencies:** Decide whether untrusted/third-party code is in scope. If isolation is needed only for reconciliation, cover the shared isolation contract once and keep the reconciliation RFC dependent on it.

    

12. **Hybrid cloud/local execution, if SD-10 is Launch.** A local companion, hybrid queues, browser execution, and a private model tier create a distinct process, credential, and data-routing boundary; do not bury it in the general worker-topology RFC.
      **Related:** SD-10. **Capability map:** 3.2.UR-02, 3.3.UR-04.1, 3.4.UR-06.
      **Subsystems / discovery:** 02, 03, 04, 07.
      **Dependencies:** Resolve SD-10 first; build on identity, worker topology, and model-routing contracts.

    

13. **Skill and capability-pack trust lifecycle, if SD-18 includes external distribution.** Third-party bundles, agent-authored changes, and poisoning checks become a cross-system supply-chain boundary if included; otherwise settle internal bundle ownership and disclosure directly in subsystem requirements.
      **Related:** SD-18, OWN-08. **Capability map:** 3.1.UR-03, 3.7.UR-05.
      **Subsystems / discovery:** 01, 03, 04, 05, 07; `04 §Zero-Trust MCP & Skill Supply Chain`, `07 §Agent Capability Pack Supply-Chain Governance`.
      **Dependencies:** Answer SD-18 first. This should not be assumed from the presence of skill-related proposals.

### Direct product-scope decisions and local reconciliations

- **PO scope batch, not RFCs:** Keep the launch yes / no choices in SD-01 - SD-22 with the product owner, per `PLANNING.md’s RFC-mode guidance`. Particularly important before dependent RFC work: SD-01 tenancy; SD-02 topology; SD-03 memory; SD-08 Token Broker; SD-11 sandbox; SD-13 policy authority; SD-14 compliance posture; SD-19 stable surface. SD-17 depends on SD-03. Resolve SD-06 and SD-10 before considering their conditional RFCs. SD-04 / 05 / 07 / 09 / 12 / 15 / 16 / 18 / 20 / 21 / 22 are also launch-scope calls, not architectural decisions by themselves.
- **Direct subsystem reconciliations:** CF-07 appears reconcilable as separate *scope* and *memory-type* axes; CF-10’s category IDs are already settled by CD-16, while category count/provider launch choices belong to SD-07 and subsystem 04; CF-14 is a naming duplicate to settle in subsystem 03. BD-03 (fluent type inference) is confined to subsystem 01 and is better settled with the compile-pass/compile-fail prototype described in planning than a prose RFC.
- **Do not RFC package names or scope bundles:** CF-12 package naming is not the framework-independent contract in BD-08; CD-03 leaves package boundaries provisional. OWN-05 (audit), OWN-07 (`AgentContext` split), OWN-09 (evaluation ownership), and OWN-11 (schedule ownership) have proposed owner divisions suitable for direct requirements drafting. SD-17 periodic memory features should not be conflated with shared scheduling or turned into a central maintenance-workflow architecture.
- **One ID reconciliation to flag:** the capability map lists **two different 3.4.UR-05 items** (approval-policy authority and `regulated` caching). Preserve both existing labels in this review, but resolve the collision before drafting/linking requirements; do not silently renumber either. Also, 3.3.UR-06 has a parent item alongside 3.3.UR-06.1/.2, so make its hierarchy explicit before relying on those links.

### Overlap and recommended order

The clearest duplicate/overlap clusters are: BD-01 with BD-10 and OWN-10 (one failure contract); BD-02 with CF-06/CF-11 and OWN-01 (one state-lifecycle decision); BD-04 with CF-01/SD-02 (one topology decision); BD-07 with CF-09 (one effect taxonomy); BD-06 with CF-08 (one stream contract); BD-09 with CF-02/OWN-03 (one redaction contract); and BD-11 with CF-04 (one middleware/tracing boundary). **Redaction enforcement at several data boundaries is not itself duplication**: use shared policy/detection with destination-specific enforcement. The “Model response → runtime” treatment belongs in the BD-09 grouping above.

Recommended sequence:

1. Batch the PO scope choices first. Start with **SD-01**, then settle the scope inputs that shrink architecture work (SD-02/03/08/11/13/14/19 and any conditional feature choices).
2. Work through **portable core / middleware**, **execution / failure semantics**, **worker topology**, then **tenant/credential identity**; these establish foundational contracts.
3. Resolve **state / memory**, then **capability governance** and **redaction**. Decide FinOps accounting against those contracts, followed by the **event-stream protocol**.
4. Only then take up the conditional RFCs for reconciliation, isolation, local execution, or supply-chain distribution if their scope decisions warrant them.

### Generating Individual RFCs

Use **one chat per RFC**, working through them sequentially. That keeps each RFC focused while letting later chats check the current RFC registry and avoid duplication. I wouldn’t stay in this chat: it contains broad planning discussion and doc-editing context that each RFC doesn’t need.

```markdown
MODE: RFC
WRITE FILES: YES

Draft only the following approved RFC:

**Execution state, resume, and memory lifecycle.** Define the authority for execution state versus projections, checkpoint/session stores, long-term memory, cache, and vector indexes. The existing conflicts describe one state-lifecycle boundary, not separate RFCs for checkpoints and vector storage.
**Related:** BD-02, OWN-01, CF-06, CF-11, SD-03; CF-07 is a likely direct reconciliation (see below). **Capability map:** 3.2.PL-12/UR-01; 3.5.PL-01/02/04/07/09/11/12 and UR-01/02/04; 3.6.PL-08/19.
**Subsystems / discovery:** 02, 05, 06; `02 §Temporal Execution Authority`, `05 §Decoupled Runtime Persistence Contracts`, `05 §Converged Storage Substrate`, `05 §Mem0 Integration Architecture`.
**Dependencies:** Resolve tenancy and SD-03 first. SD-17’s advanced memory features are separate product calls, not implied by choosing a state architecture.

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
Read `docs/PLANNING.md` and `docs/requirements/RELEASE-SCOPE.md` to understand our current planning state, conventions, and index structure.

### Scope Boundaries
* **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`.
* **Strictly ignore `docs/incoming/`:** Those are raw historical notes already extracted into `docs/discovery/`. Do not list, read, or grep inside `docs/incoming/`.

### Task
Resolve open scope issue **SD-02** (Worker Topology at Launch) across our active planning documentation. Do **not** create an ADR for this decision — record it directly in `RELEASE-SCOPE.md` and propagate it to the affected RFC and discovery files.

### Locked Decision
At launch, the platform supports **dedicated out-of-process Temporal worker pools connecting to an external Temporal cluster only** (or the standard Temporal container in Docker Compose for local development).

* **Canonical Topology:** The Backstage backend plugin operates strictly as a Temporal **client** (starting, signaling, and querying workflows and streaming events). All workflow and activity execution runs in dedicated out-of-process worker pools against an external Temporal service.
* **Local Development Parity:** Local development uses the existing Docker Compose stack to run external Temporal alongside other infrastructure dependencies rather than an embedded runtime.
* **Cross-Reference Alignment (`CF-01` & `RFC-200`):** Ensure `CF-01` and `docs/rfc/RFC-200-control-plane-worker-topology.md` reflect this single external-cluster + dedicated-worker model with no embedded fallback paths.
* **Explicit Non-Goal:** Embedded Temporal mode (bundling a lightweight, single-process SQLite-backed Temporal server inside or alongside the Backstage runtime for local development or low-volume production) is explicitly out of scope.

### Execution Rules
1. **Search active docs first:** Search `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/` for all occurrences of `SD-02`, `CF-01`, `embedded`, `worker topology`, and `RFC-200` so no index or dependent file is left out of sync.
2. **Preserve all IDs:** Do **not** renumber any existing `REQ-*`, `SD-*`, `ADR-*`, or `RFC-*` identifiers—they are cross-referenced across multiple files.
3. **Update affected docs:**
   - Mark `SD-02` as resolved in `docs/requirements/RELEASE-SCOPE.md` (and `docs/requirements/00-INDEX.md` if status is tracked there) with the locked decision and explicit non-goal.
   - Check `CF-01` in `docs/requirements/RELEASE-SCOPE.md` (or wherever `CF-01` is defined) to verify consistency and remove any open ambiguity tied to `SD-02`.
   - Propagate the locked worker topology into `docs/rfc/RFC-200-control-plane-worker-topology.md` and any affected `docs/discovery/` files (`02-durable-execution-engine.md`, `06-backstage-control-plane.md`, etc.).
4. **Report changes:** Summarize every file modified, confirm no IDs were renumbered, and list any upcoming RFCs in `docs/rfc/00-RFC-INDEX.md` that will need to honor this decision.

```

