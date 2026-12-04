# Advanced memory

## Scope Decisions

| ID | Decision | Affects | Blocking? |
| :--- | :--- | :--- | :--- |
| SD-17 | **Advanced memory.** Organizational knowledge promotion, self-healing memory, consolidation workflows, and learned user defaults. Repository/AST/code-graph indexing is no longer part of this decision: it is deferred by `DF-08` through [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). | 05, 02 | No (SD-03 is resolved; the remaining advanced features are separate scope decisions) |

## Explicit Deferrals

| ID | Deferred Item | Source | Architectural Constraint at Launch |
| :-- | :-- | :-- | :-- |
| DF-08 | Repository-wide source-code embeddings, asynchronous AST indexing, and code-graph/vector weaving (`3.5.UR-06`; AST/code-graph indexing dimension of SD-17 only) | 05 §Hybrid Catalog Graph Weaver, Asynchronous AST Indexing & Run-Scoped Workspace Store; SD-17; CF-06; [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md); [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) | `@vectorstores` must preserve source, repository, path, blob/content hash, chunker/embedding version, collection, and metadata seams so source-code indexing can be introduced without replacing the core API. No launch requirement may build repository AST embeddings or a code graph. SD-17 remains open for organizational knowledge promotion, self-healing memory, consolidation workflows, and learned defaults. |

## Capability Map Items

### 3.2.UR-05 Cross-team sibling workflow collision detection, alert aggregator / quiet-hours workflows, and monthly knowledge-promotion consolidation (SD-17, SD-22).

This bullet bundles three separate proposed workflows, not one feature:

- **Cross-team collision detection:** Before a high-impact change, check whether another workflow is changing a related system. For example, warn or pause if one team is migrating a database while another is deploying a service that depends on it. See [collision detection](docs/discovery/02-durable-execution-engine.md#L570).
- **Alert aggregation and quiet hours:** Group and deduplicate related alerts to reduce noise. During quiet hours, hold non-urgent external notifications until working hours; critical alerts bypass the hold. See [alert workflows](docs/discovery/02-durable-execution-engine.md#L450).
- **Monthly knowledge promotion:** Periodically identify useful team memories, scrub sensitive information, and propose documentation updates in a PR for human review-not automatically publish them. See [knowledge consolidation](docs/discovery/02-durable-execution-engine.md#L575).

**What's unresolved:** Whether these advanced capabilities belong in launch. SD-17 covers advanced memory and consolidation; SD-22 covers alert aggregation and quiet hours. Neither decision explicitly names cross-team collision detection, so its scope ownership needs clarification.

**Cross-team collision detection details**


Reliable organization-wide collision detection would be a substantial coordination system, and the existing proposal doesn’t fully solve that problem.

**What the notes propose**

Before a high-impact action:

- Look up the target in the Backstage Catalog and identify its system and nearby dependencies.
- Search Temporal for running workflows targeting those entities.
- Use short-lived leases on the affected resources so participating workflows coordinate before mutating them.
- Warn, wait, or stop if another participating workflow holds a conflicting lease.

See the [workflow proposal](docs/discovery/02-durable-execution-engine.md#L570) and [gateway lease proposal](docs/discovery/04-tool-and-capability-registry.md#L515).

**The limitations**

- Not a global registry of all work: Temporal only knows about workflows using this platform. A manual database migration or an independent CI/CD pipeline would be invisible unless separately integrated.
- The dependency graph may be incomplete or stale. A Catalog relationship doesn’t necessarily mean two changes conflict, and missing relationships hide possible conflicts.
- Searching isn’t locking. Two workflows can both see “no conflict” and then start. Temporal Visibility can also lag. Safe exclusion requires an atomic coordination mechanism followed by all participating actions.
- Leases are difficult: expiry, renewal, crashes, and stale workers need careful handling. A lease alone cannot prevent an expired worker from making a late external write unless the target or surrounding protocol can reject it.
- Broad locks can block unrelated teams, while narrow locks can miss real conflicts.

**A smaller starting point**

I would not promise general cross-team collision detection at launch. A simpler progression would be:

1. Start with exact-resource protection for platform-managed mutations, such as two workflows changing the same repository or deployment.
2. Optionally show advisory warnings for related Catalog entities, clearly labeled as incomplete.
3. Add dependency-aware blocking or integrations with external change-management systems only if there’s a demonstrated need and a clear coordination contract.

The feature’s launch scope is currently unresolved—and the document itself notes that neither **SD-17** nor **SD-22** explicitly owns it: **3.2.UR-05**.

Also, querying an ITSM system for conflicts only covers changes **known to that system**; it isn’t automatically a complete global work registry.

**Alert Aggregation and Quiet Hours**

A global registry of all alerts is not necessary for the proposal as written. But aggregation does require some shared state for the alerts the platform receives and groups.

**What the current proposal describes**

The discovery notes propose a Temporal workflow per tenant and team. Alerts sent to that workflow are held during a batch window, grouped or deduplicated, and emitted as one notification. Temporal would persist that workflow’s pending state; it would not automatically know about alerts in every external system.

For example, if three platform workflows notify the same team about a failing deployment, the team’s aggregator could hold those three notifications and send one summary. It could not deduplicate against a PagerDuty alert that it never received.

Quiet hours need less state: record the pending notification and when to deliver it. The proposal also says to show an in-app notification immediately. The scope notes describe critical alerts as bypassing the hold.

**Is this overlapping with existing tools?**

Potentially, yes. The `incidents` and `observability` categories already cover systems that manage alerting, routing, and on-call response. Their actual grouping and scheduling capabilities vary by provider.

My recommendation would be to use those systems as the authority for operational alerts, where configured, rather than build another general-purpose alert manager. Platform-side batching could remain an optional feature for notifications generated by our own workflows.

If we do build that feature, details still need decisions: how alerts are correlated, whose timezone and quiet hours apply, what happens when an alert resolves before delivery, and how retries avoid duplicate notifications. It also must not delay critical on-call escalation.

**Status:** This remains an open launch-scope decision under **SD-22**, not a settled requirement.

**Monthly Knowledge Promotion**

This is **a specific proposed memory feature that uses shared scheduling infrastructure**, not inherently a dedicated part of **subsystem 02** or one job in a single master batch.

- **Subsystem 05** describes the [`knowledge-promotion pipeline`](docs/discovery/05-context-memory-and-rag.md#L305): select eligible team memories and propose documentation changes for review.
- **Subsystem 02** describes [`running that feature monthly`](docs/discovery/02-durable-execution-engine.md#L575) using Temporal.
- The [`scope notes`](docs/requirements/RELEASE-SCOPE.md#L3612) leave advanced memory and knowledge promotion open under SD-17.

We could support scheduled workflows without shipping knowledge promotion. Equally, if we decide to support promotion, its cadence and whether it is built-in remain choices.

**Proposed periodic work**

| Proposed task                         | Purpose                                                      | Status / distinction                                         |
| ------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **Memory janitor**                    | Deduplicate and consolidate memories; also archive expired records. | [`Weekly proposal`](docs/discovery/02-durable-execution-engine.md#L407). Archiving overlaps with retention cleanup, but consolidation is distinct. |
| **Expired memory cleanup**            | Purge expired or archived memories.                          | [`Nightly sweeper proposal`](docs/discovery/05-context-memory-and-rag.md#L475); ownership and scheduling need reconciliation. |
| **Run scratchpad cleanup**            | Remove temporary run-scoped memories.                        | [`Completion cleanup with scheduled fallback`](docs/discovery/02-durable-execution-engine.md#L314). |
| **Transcript and run-data retention** | Delete expired transcripts, run events, and applicable checkpoint data. | [`Storage cleanup`](docs/discovery/05-context-memory-and-rag.md#L44) overlaps the [`Temporal sweeper`](docs/discovery/02-durable-execution-engine.md#L473). |
| **Artifact cleanup**                  | Remove expired or orphaned temporary artifacts.              | [`Sweeper`](docs/discovery/02-durable-execution-engine.md#L473) or [`storage lifecycle policies`](docs/discovery/05-context-memory-and-rag.md#L276). |
| **Pending erasure requests**          | Complete applicable offboarding-related erasures.            | Included in the [`nightly sweeper proposal`](docs/discovery/02-durable-execution-engine.md#L473); explicit erasure is also discussed. |
| **Expired webhook-token cleanup**     | Remove expired control-plane webhook tokens.                 | [`Backstage housekeeping proposal`](docs/discovery/06-backstage-control-plane.md#L894); cadence unspecified. |
| **Temporal history retention**        | Expire closed workflow histories.                            | [`Temporal namespace retention`](docs/discovery/02-durable-execution-engine.md#L473), not a platform-authored cron job. |
| **Disaster-recovery drills**          | Restore backups in isolation and verify recovery, including index rebuilding. | [`Monthly proposal`](docs/discovery/07-nfrs-security-observability.md#L474); potentially infrastructure/CI-operated. |
| **User-defined automations**          | Run approved workflows on a schedule, such as recurring audits. | [`Schedule-management proposal`](docs/discovery/02-durable-execution-engine.md#L162); not necessarily platform maintenance. |

**How I’d frame it**

Treat **scheduling and operational controls**—history, failure reporting, overlap, budgets, and permissions—as shared platform capabilities. Then decide separately which jobs are needed, who owns each, and whether each runs through Temporal, Backstage housekeeping, or an external system. That does **not** require one central “maintenance workflow” to execute everything.

The existing direction already makes a `scheduler distinction`: Temporal for user/workflow runs, Backstage’s scheduler for internal housekeeping. The boundary for particular jobs, especially retention, still needs clarification.

### 3.5.UR-06 Asynchronous AST Indexing / Code-Graph Weaver (DF-08).

Repository-wide source-code embeddings, AST/code-graph semantic indexing, and code-vector weaving are post-launch. This resolves only that dimension of SD-17 and does not close SD-17's other advanced-memory items.

This proposes building a searchable picture of the codebase in the background:

**AST-based source-code indexing:** Make code structure—functions, classes, and possibly their relationships—searchable. This can be useful without combining it with Backstage Catalog data.

**Combined code, documentation, and Catalog context:** Connect or assemble information across those sources. This could work without building our own AST index—for example, by using an existing code-search service.

**Asynchronous:** Refresh the index after events such as repository updates, without making the user wait for indexing during a request. It describes *how an index is maintained*, not what users can do with it. It should be a requirement of whichever indexing capabilities need background updates, including freshness and failure reporting.

One clarification: the [`discovery proposal`](docs/discovery/05-context-memory-and-rag.md) describes combining Catalog graph results with semantic retrieval; it doesn’t clearly establish that we need to build a single unified code graph. That distinction needs a decision.

The existing [`Catalog / TechDocs re-index hooks`](docs/requirements/RELEASE-SCOPE.md#L7829) also overlap with refresh behavior, so the entries should reference a shared indexing mechanism rather than assume separate pipelines. Neither AST parsing nor Catalog traversal inherently requires embeddings or a new vector database.

**Unresolved:** Whether this advanced indexing capability belongs in launch under SD-17. See the [indexing proposal](docs/discovery/05-context-memory-and-rag.md#L324).

**Unresolved**

### 3.5.UR-05.1 Three-stage organizational knowledge promotion (SD-17).

**Knowledge promotion:** Move suitable knowledge from private memory to authorized team memory, then potentially propose it as a reviewed TechDocs or skill PR.

Share a useful finding with an authorized team, potentially proposing it for review as TechDocs or a skill. Sharing to team memory and proposing a documentation PR could themselves be separate decisions; neither should require that knowledge first live in someone’s private memory.

**Unresolved:** Whether these ship under SD-17, assuming long-term memory itself is included under SD-03. See [promotion](docs/discovery/05-context-memory-and-rag.md#L304) and [memory repair](docs/discovery/05-context-memory-and-rag.md#L641).

### 3.5.UR-05.2 Self-healing memory loop (SD-17).

**Memory feedback and repair:** Let users flag a bad memory; reduce its prominence and review it for correction or deletion. Shared knowledge needs appropriate governance.

Identify an incorrect memory and correct or remove it. Basic authorized correction overlaps with `3.5.PL-08`; the additional *self-healing* proposal is automated review, ranking, or repair. I’d distinguish those rather than make ordinary correction depend on automation.

Mem0’s [comparison](https://docs.mem0.ai/platform/platform-vs-oss) says its **managed Platform supports memory feedback**; OSS does not. The managed [feedback API](https://docs.mem0.ai/platform/features/feedback-mechanism) accepts positive or negative feedback on a memory, and Mem0 says it uses feedback to improve results over time.

But its documentation does **not** establish that negative feedback immediately suppresses, corrects, or deletes that memory. We should not equate feedback with our entire proposed repair loop.

Mem0 Platform also documents **[Dream](https://docs.mem0.ai/platform/features/dream)**, which can merge duplicates and mark older facts as superseded. That is related, but separate from feedback; notably, superseded memories can still appear in default reads. We should verify the behavior and controls of the exact version we use.

**Complexity and blockers**

I don’t see an inherent **extreme-complexity blocker** for a governed implementation across both modes:

- **Relatively straightforward:** Record feedback, let an authorized user correct or delete their own memory, and show operation status. Both modes document update and delete operations.
- **Moderate:** Flag shared memories for review and prevent an untrusted user from altering team knowledge. Track asynchronous provider operations and failures.
- **Harder:** Reliably stop a flagged memory from being used immediately across concurrent requests, caches, and backend failures. This requires a platform-enforced read-time suppression mechanism, not just a lower relevance score.
- **Hardest:** Automatically decide whether a memory is false and rewrite it correctly. Evidence may be missing or stale, and an automated repair can introduce a new error. Managed Dream does not automatically prove our governance requirements are met.

A further distinction: **“irrelevant to this query”** is not the same as **“false.”** The former might affect ranking; the latter may warrant suppression and review.

**Recommendation**

Implement **platform-owned feedback and governed correction** for both modes, with clear pending / failure states. Use managed Mem0’s native feedback as an optional integration—not as the sole source of our guarantees. For automated repair, define and test the desired behavior before deciding whether Mem0’s managed features satisfy it or whether we need additional platform logic.

The existing [`repair proposal`](docs/discovery/05-context-memory-and-rag.md) outlines one possible implementation, but its canonical database, scoring formula, and automated repair workflow are **design proposals**, not prerequisites we should assume.

**Unresolved:** Whether these ship under SD-17, assuming long-term memory itself is included under SD-03. See [promotion](docs/discovery/05-context-memory-and-rag.md#L304) and [memory repair](docs/discovery/05-context-memory-and-rag.md#L641).

### 3.5.UR-05.3 Learning user defaults from clarifications (SD-17).

Learned defaults:** Remember an explicit standing preference from a clarification, such as "default to staging unless I say otherwise."

Remember a user’s explicitly stated ongoing preference from a clarification. A one-time answer such as “staging” should not automatically become “always use staging.” A saved preference also never replaces authorization or required approval.

3.5.UR-05.1, 3.5.UR-05.2, and 3.5.UR-05.3 should all reuse [`memory scoping and write-gates`](docs/requirements/RELEASE-SCOPE.md#L6954), but can have separate decisions, requirements, and tests. The scheduled [`knowledge-promotion item`](docs/requirements/RELEASE-SCOPE.md#L2344) should link to the promotion capability rather than duplicate it.

This feature is feasible, but we need to decide whether a saved default is **helpful context** or a **reliably applied setting**. That choice affects the implementation.

**Example user experience**

An agent asks:

> Which environment should I investigate?
> **Staging** / Production
> ☐ Remember staging as my default for troubleshooting

If the user selects staging without checking the box, the answer applies **only to this run**. If they explicitly ask to remember it, the platform saves a personal preference for later runs.

**How it would work**

**1. Capture the answer separately from the preference**

The clarification response would contain two distinct pieces of information:

```text
Current answer: staging
Remember for future troubleshooting: yes
```

The existing [`clarification proposal`](docs/requirements/RELEASE-SCOPE.md#L3277) handles pausing and resuming the run. The standing preference is a separate, optional write; answering the question alone must not silently create it.

The platform validates the response, identifies the authenticated user, and applies the [`memory write-gates`](docs/requirements/RELEASE-SCOPE.md#L6954). The discovery notes already propose capturing explicit preferences in [`Mem0`](docs/discovery/05-context-memory-and-rag.md#L242).

**2. Save a scoped preference**

Conceptually, the record needs to express:

```text
Owner:       current tenant + authenticated user
Preference:  default environment
Value:       staging
Applies to:  troubleshooting workflows
Source:      explicit user choice
```

The exact schema is not settled. Importantly, the model must not choose another user’s scope or promote a personal preference into shared team memory.

The current run can proceed using the answer even if saving the *optional* preference fails, but the UI must say it **wasn’t saved** or is **pending**—not claim success.

**3. Use it in a later run**

When the same user starts a matching troubleshooting workflow:

1. Check for an explicitly supplied environment.
2. If there isn’t one, find an applicable saved preference.
3. Validate that the environment still exists and is permitted.
4. Tell the user which default is being used.
5. Apply normal authorization and any required approval before actions.

An explicit choice for the current run takes precedence over a preference. Mandatory policy always takes precedence over both.

**4. Let the user change or remove it**

The user should be able to inspect, update, and delete the preference through the `memory-management capability`. Deletion must invalidate relevant caches and track any pending Mem0 operation.

**The main design decision: how reliably must it apply?**

**Option A: Mem0 recall**

Save the preference in Mem0 and retrieve it as relevant memory.

- **Simpler and consistent with our memory choice.**
- Appropriate for preferences such as “I like concise explanations.”
- Semantic retrieval may miss a preference, retrieve an outdated one, or find conflicting ones. We should not promise it will always apply.

**Option B: Deterministic preference lookup**

For defaults that must reliably apply, maintain a structured, keyed preference and resolve it explicitly. Mem0 can still hold contextual memories, but a semantic search result would not be the authority for the setting.

- **More predictable** for a default environment.
- Requires a defined preference schema, conflict rules, lifecycle, and a decision about where its authoritative record lives.
- If the record and Mem0 are both updated, synchronization and failure handling must be designed; they cannot be assumed atomic.

**My preference:** use Mem0 for advisory personalization. If we want the UI to promise “always default to staging,” use deterministic preference resolution for that setting rather than relying solely on semantic recall. That does not require making every preference a separate database-backed setting.

**Main difficulties**

- **Scope and intent:** “Always use staging” may mean this workflow, this service, or all future work. Ask or make the chosen scope visible; don’t infer it broadly.
- **Safety:** A remembered production target is not permission or approval. For consequential actions, policy may still require fresh confirmation.
- **Conflicts and staleness:** Preferences can change, environments can disappear, and multiple applicable defaults can disagree. Define precedence and ask rather than guess when unresolved.
- **Backend behavior:** Managed Mem0 and OSS have different filters and completion behavior. Verify both support the required scoping and track asynchronous writes; don’t claim a pending save completed.
- **Privacy:** A developer’s preference is personal context. It should not leak into shared channels or other users’ runs.
- **Retries and concurrency:** Duplicate clarification submissions or retried writes must not create conflicting preferences. A user’s correction or deletion also needs to take effect consistently.

**Bottom line:** Explicit preference capture is a reasonable feature, not an unusually difficult one. The consequential decision is whether it is **best-effort personalization** or a **deterministic setting users can depend on**.

***How would the agentic workflow know to ask the "Example user experience"? Would it be hard coded in via our fluent API?***

There are **two separate questions**:

1. **Why ask which environment?** The workflow needs an environment but doesn’t have a suitable one.
2. **Why offer to remember it?** The platform recognizes that this kind of answer can be saved as a user preference.

The first could be either author-defined or agent-initiated. The second should be governed by the platform—not left entirely to the model.

**Option 1: Workflow author declares the input**

For a workflow that always needs an environment, the author could declare it:

```typescript
// Illustrative proposal—not an existing API
.input('environment', {
  required: true,
  choices: ['staging', 'production'],
  preference: 'troubleshooting.environment',
})
```

The runtime would check for an explicit input or applicable saved preference. If neither exists, it asks the user. Because the field is associated with a recognized preference, the UI could offer **“Remember my selection”** after the user chooses.

This doesn’t hard-code the question into each agent’s implementation, but it does let the author declare **what the workflow needs**.

**Option 2: The agent asks during reasoning**

Sometimes the author won’t know in advance that the environment is needed. The model could use the proposed [`ask_clarification tool`](docs/discovery/03-agent-reasoning-runtime.md#L288):

```text
Agent: I need to inspect deployment logs, but don't know the environment.
Agent → ask_clarification: “Which environment should I investigate?”
```

The current proposal supports questions and choices, but **does not yet define the “remember this answer” contract**. We’d need to extend it so a question can refer to an approved preference type. The platform would validate that association and decide whether to offer the checkbox. The model’s request alone would not authorize saving anything.

**Implementation Approach**

I’d implement this as a **clarification extension**, backed by a trusted preference definition. The following is a design sketch, not an existing API.

**1. Register an approved preference**

The platform or an authorized plugin defines what can be remembered:

```typescript
// Illustrative registration
registerPreference({
  id: 'troubleshooting.environment',
  label: 'Default environment for troubleshooting',
  scope: 'user',
  validate: isAvailableEnvironment,
});
```

The definition supplies the trusted label, value validation, and scope. The model cannot invent a new preference type or choose another user as its owner.

**2. Associate it with a clarification**

A workflow author allows the preference for a particular input or agent step:

```typescript
// Illustrative workflow declaration
.input('environment', {
  preference: 'troubleshooting.environment',
})
```

For a dynamic question, the agent could request that same approved association:

```typescript
askClarification({
  question: 'Which environment should I investigate?',
  field: 'environment',
  preference: 'troubleshooting.environment',
});
```

The runtime checks that this workflow actually permits that preference for this field. It should use the **trusted preference label** in the UI rather than trust model-generated wording about what will be saved.

**3. Present the choice**

The platform validates the request and, if policy permits saving the preference, renders:

```text
Which environment should I investigate?

  ○ Staging
  ○ Production

  ☐ Remember my selection as my default environment for troubleshooting
```

The checkbox starts unchecked. If remembering is unavailable or prohibited, the user can still answer the question without it.

**4. Validate and resume**

The submitted response might look conceptually like:

```typescript
{
  "questionId": "question-123",
  "answer": "staging",
  "remember": true
}
```

The backend authenticates the responder and validates the answer against the **stored, active question**. Temporal resumes the workflow only for the matching question; stale or duplicate responses must not create a preference.

If `remember` is checked, an Activity invokes the governed preference write using the authenticated tenant and user—not identity or scope supplied by the model. The user sees whether saving is **pending, successful, or failed**. The current run can still use the validated answer if the optional save fails.

**5. Apply it in later runs**

For a deterministic environment default, I’d use a structured preference record keyed by user and preference ID:

```text
explicit run input
  → saved user default
  → ask for clarification
```

Before using the saved value, validate that it is still available and permitted. **Authorization and approvals still apply.** The user can change or delete the preference through memory management.

Mem0 remains our memory solution, but for a setting we promise to apply reliably, semantic recall alone is not a guaranteed keyed lookup. If we also copy this structured preference into Mem0, we need explicit synchronization and deletion behavior; I wouldn’t add that duplication unless it serves a purpose.

**Important implementation details**

- **Retry safety:** Use a stable clarification response ID; retries must not create duplicate saves. Remote Mem0 writes may need reconciliation if their outcome is unknown.
- **Scope:** The checkbox must state whether the preference applies to this workflow, service, or broader troubleshooting.
- **Trust:** The model may suggest a question, but cannot override approved preference definitions, authorization, or data policy.
- **Failure handling:** A saved default that is stale, inaccessible, or conflicting should cause a new clarification—not a silent guess.

The existing notes cover [`clarification suspension`](docs/discovery/02-durable-execution-engine.md#L1185) and [`explicit preference capture`](docs/discovery/05-context-memory-and-rag.md#L242) separately. The **preference association, checkbox, and validated save flow** are the missing contract.

**My recommendation**

A user could also explicitly say, “Remember that I prefer staging for troubleshooting,” without waiting for a checkbox. That still needs validation and the same memory-write controls.

Support **both**:

- Use **declared inputs** when an environment is predictably required.
- Let the agent **ask dynamically** when a need arises during the task.
- Use one shared clarification and preference mechanism underneath.

For safety-critical requirements, don’t rely solely on the model deciding to ask: the workflow or capability must validate that the target is present and authorized before acting. And in either path, the checkbox should refer to the **user’s selected answer**, not assume staging before they choose.

**The Stored, Active Question**

It’s the **particular clarification currently waiting for an answer** in a workflow run.

For example, the workflow pauses with a record like:

```json
{
  "questionId": "question-123",
  "runId": "run-456",
  "status": "awaiting_answer",
  "field": "environment",
  "allowedAnswers": ["staging", "production"]
}
```

The server uses that record to verify that the response belongs to the right run and question, is still expected, and contains an allowed answer. That prevents an old browser tab or duplicate submission from answering the wrong question—or saving a preference after the question has expired.

**Stored** doesn’t necessarily mean a separate database table. Temporal can hold the pending question in durable workflow state while the run waits; a UI-facing projection may also be useful. The exact contract is still a proposal.

**Where are these persisted?**

In the proposed design:

- **Pending question and answer:** Temporal workflow state and execution history, with an optional UI-facing projection in `RunStore` or `SessionStore`.
- **Remembered preference:** Potentially Mem0 for advisory recall. For a reliably applied setting, I recommended a structured record in PostgreSQL; whether to also put it in Mem0 remains a design decision.

So Mem0 would store the **lasting preference**, if we choose that approach—not the question the workflow is currently waiting to have answered.

**Unresolved:** Whether these ship under SD-17, assuming long-term memory itself is included under SD-03. See [promotion](docs/discovery/05-context-memory-and-rag.md#L304) and [memory repair](docs/discovery/05-context-memory-and-rag.md#L641).