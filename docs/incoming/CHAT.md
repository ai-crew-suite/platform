# Chat

## Chat interface where users can interact with an LLM

In **Subsystem 06 (`Backstage Control Plane & Surface Layer`)** and **`RFC-006` / `ADR-010`**, the Backstage UI provides a multi-turn **Session & Run Chat Surface** (`P7` durable sessions spanning runs, follow-up turns, and an interactive chat drawer/view) backed by:

- **REST ingress** (`/api/agent-orchestrator/v1/sessions` and `/runs`) for submitting messages, `#`/`@` mentions (`3.3.UR-06.2`), and follow-up chips (`3.3.UR-06.1`).
- **SSE streaming (`AgentStreamPart` per `RFC-006`)** for real-time token streaming (`.addStreamingStep()` per `ADR-017`), structured `ask_questions` clarification cards (`CF-14`), HITL approval cards (`RFC-400`), and optional voice mode (`RFC-008` / `ADR-016`).

**Important architectural distinction (`CD-05` / `ADR-004`):** Users are **not** chatting with a raw, unscripted LLM wrapper—every chat session is backed by a **published, approved workflow/agent definition** (though a workflow can be a flexible multi-turn conversational agent loop with governed tools, or a structured multi-step workflow).

## How the model is chosen for that chat interface

Model selection is **never hard-coded to a single vendor** and follows a **governed layered resolution** across Subsystems 01, 03, 06, and 07:

1. **Operator / Platform `ModelRegistry` (`3.6.UR-07` & `03`):** Operators configure available LLM providers, models, capability tiers (e.g., `fast`, `reasoning`, `coding`), rate-card pricing (`RFC-005`), and compliance tags (`dataResidency`, `zeroDataRetention`, `approvedRegulated` per `ADR-008` / `3.3.UR-04.2`) in Backstage `app-config.yaml`.
2. **Workflow / Step Author Selection (`01` / `03`):** The workflow or agent step specifies its model requirement—either by **logical tier** (recommended, e.g., `tier: 'reasoning'` or `'fast'` for intent classification `3.3.UR-06.3`) or an **explicit approved model ID**, with ordered **failover candidates** (`ADR-014` L0 redirect-only failover).
3. **Policy & Data-Sensitivity Filtering (`07` / `ADR-008`):** Before `ModelExecutor` (`RFC-002` Activity) calls the provider, the platform filters candidate models against tenant/administrative overrides (`3.6.UR-07`), data-sensitivity rules (e.g., forcing ZDR/approved endpoints when `regulated` data is present), and FinOps budget limits (`RFC-005`).
4. **End-User Override (Only If Explicitly Permitted):** By default, end users do **not** arbitrarily pick unapproved models in chat; a workflow can only expose a user-selectable model choice if the workflow's input schema and administrative policy explicitly allow it.

## Users giving directions to steer / direct the current workflow via the chat interface

**Through three distinct, replay-safe Temporal mechanisms (`P7`, `RFC-002`, `RFC-006`, `RFC-008`, `CF-14`):**

1. **Mid-Run Steering & Abort Signals (`P7` & `RFC-008` / `3.2.UR-03`):**
   - While a workflow is actively running, a user can send a steering instruction (e.g., *"Wait, check `payments-db` instead"* or *"Stop"*) via chat (or voice barge-in `RFC-008`).
   - The control plane validates `(tenantId, principalId)` authorization (`RFC-201`), scrubs the text through `RedactionEngine` (`ADR-008`), records an audit event (`RFC-004`), and sends an idempotent **`steer`** or **`abort`** Temporal signal (`RFC-002`) to the active workflow.
   - At the workflow's safe step/iteration boundary, the workflow reads the queued `steer` signal and adjusts its next step/reasoning turn (or terminates cleanly on `abort`).
2. **Structured Clarification & HITL Responses (`CF-14` `ask_questions` & `RFC-400`):**
   - When the workflow pauses waiting for user direction (`ask_questions` or a HITL approval gate), the chat UI renders an interactive card; submitting an answer resumes the suspended Temporal workflow deterministically (`RFC-002` §2.3).
3. **Follow-Up Turns Within a Durable Session (`P7` / `RFC-501`):**
   - Once a run completes (or reaches a checkpoint), sending another message in the same session starts a follow-up run linked to the durable `SessionStore` history (`RFC-501`) so the user can iteratively refine or direct next steps.

## How Users Currently Add Context to a Workflow

Right now, users can supply context through **four explicit mechanisms**:

1. **Typed Launch Inputs (`inputSchema` / `DefinitionManifest` — `RFC-001` / `RFC-200`):** Filling out fields on the workflow launch form (or passing `{ agentId, input: { entityRef } }` from a Backstage entity page per `3.5.PL-06`).
2. **`#`/`@` Mention Expansion (`3.3.UR-06.2` / `3.6.UR-06`):** Typing `@component:default/checkout-service` or `#run:<runId>` in the chat composer, which expands at control-plane ingress into a bounded, permission-filtered, redacted metadata summary.
3. **Interactive Clarifications (`ask_questions` — `CF-14`):** Answering structured questions when a workflow suspends to ask for missing details.
4. **Chat Follow-Up Messages & Mid-Run `steer` Signals (`P7` / `RFC-002` / `RFC-501`):** Typing messages in the chat composer (which either start a follow-up turn in the durable `SessionStore` or send a mid-run `steer` signal to the active workflow).

### Is Everything The User Types in Chat Evaluated for Adding to Context, or Treated as Direction to the LLM?

**It is treated primarily as turn input / direction to the active workflow—NOT automatically extracted into long-term context unless a step explicitly saves it:**

- **For the active session (`SessionStore` — `RFC-501`):** Every user message is appended to the session's durable turn history (after `RedactionEngine` scrubbing per `ADR-008`) and passed to the workflow's agent step as conversational input / `steer` direction.
- **For long-term memory (`Mem0` — `RFC-501`):** User chat messages are **not** blindly auto-indexed into Mem0 on every turn; long-term memory writes go through explicit governed `MemoryWriteGate`s (`RFC-501` / `SD-17`), and remember `3.5.UR-05.3` (`DF-25`) deferred automatic learning of standing user defaults from clarifications until post-launch.



