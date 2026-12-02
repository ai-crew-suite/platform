# Analysis of Caveman

## Pass 1: “Say less” — the Caveman voice

### Executive summary

Caveman treats concision as a response contract, not a character voice. Its default mode puts the answer first, removes ceremony, and keeps each sentence focused. `ultracave` applies stronger compression by allowing fragments and removing repeated facts. Both modes explicitly preserve technical meaning and exact payloads.

The useful lessons for our platform are:

1. **Separate presentation from reasoning and authority.** A concise voice changes generated prose; it must not change user prompts, tool permissions, workflow decisions, or the facts supplied to the model.
2. **Specify what compression must preserve.** Negation, limits, numbers, units, technical terms, code, commands, paths, errors, language, and step order are explicit invariants.
3. **Define when concise output is unsafe or unhelpful.** Security warnings, irreversible actions, order-sensitive steps, and confused users get clear full prose.
4. **Keep the voice out of durable artifacts by default.** Caveman uses normal prose for code, comments, documentation, commits, and other persisted or external content.
5. **Measure output savings separately from total cost and correctness.** The published voice results are small-sample output-token comparisons, not evidence of lower overall spend or semantic equivalence.

These are design recommendations, not new platform decisions. This pass covers only the “Say less” response-style feature; it does not assess Caveman’s other feature areas.

### Review basis and limits

- Reviewed Caveman checkout at [`41d4d9afb04a62a4ced3285326998b44895493b1`](https://github.com/JuliusBrussee/caveman/tree/41d4d9afb04a62a4ced3285326998b44895493b1), including [`README.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/README.md#say-less-the-caveman-voice), [`skills/caveman/SKILL.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/caveman/SKILL.md), [`skills/ultracave/SKILL.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/ultracave/SKILL.md), [`docs/HONEST-NUMBERS.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/HONEST-NUMBERS.md), and [`evals/README.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/evals/README.md).
- Checked the live [Caveman Skills and Hooks documentation](https://docs.caveman.so/caveman/skills) and [Caveman benchmark documentation](https://docs.caveman.so/caveman/benchmarks) on 2026-12-01.
- Metrics below are Caveman-reported. We did not independently run its benchmark or verify model behavior. Caveman’s documentation also says its current fidelity eval has no committed, reviewed result.

### 1. Response contract

**What Caveman does.** The standard `caveman` skill asks for answer-first responses, with a short reason and next step where useful. It removes greetings, filler, recap, and hedging. Its “one idea per sentence” guidance uses ASD-STE100 as a style reference: short, active sentences and one term per concept. Articles may be omitted where meaning stays clear; invented abbreviations and deliberately broken grammar are rejected.

`ultracave` is a stricter sibling mode. It permits fragments, removes repeated facts, and favors the shortest sufficient answer. The distinction is meaningful: standard Caveman favors concise, readable sentences; Ultracave prioritizes payload density while retaining a clarity floor.

**What it does not do.** The response skill instructs the model how to write. It does not compress the user’s input, context, files, or reasoning. User prompts remain unchanged. The voice is an output preference, not a prompt-rewriting or context-reduction mechanism.

### 2. Fidelity and safety boundaries

The skill spells out a useful preservation floor:

- Never omit `not`, `never`, `no`, `only`, or `except`.
- Preserve numbers and units exactly.
- Keep code, commands, paths, API names, and quoted error text verbatim.
- Preserve the user’s language and keep one stable term for each concept.
- Do not shorten existing code comments unless asked.
- Do not compress prose when doing so creates ambiguity or scrambles step order.

It also names cases that should switch back to full prose: security warnings, irreversible actions, steps whose order matters, and a user who appears confused or repeats a question. Concise style resumes after the critical explanation. Persisted or external artifacts use normal prose by default, so an output preference does not silently degrade documentation or code-review records.

This is stronger than “be brief”: it defines the invariants and exceptions that bound the optimization. It remains a model instruction, however, not a hard correctness guarantee. The prompt cannot prove that every negation, limit, or payload survived in every answer.

### 3. Activation and mode state

The skill persists for the session until the user explicitly stops it or requests normal mode. Caveman provides explicit mode commands, a status command, and a stronger Ultracave mode. Its documentation notes a host difference: some integrations track mode state, while others rely on conversation context and must report that state is not tracked.

This is a useful interaction pattern for our platform: make response style visible, explicitly switchable, and scoped to a session or user preference. Do not infer activation from a configured default or quoted text. Where the host cannot persist state reliably, expose that limitation instead of claiming a tracked mode.

### 4. Evidence and limits

Caveman reports that, on ten development questions with `claude-opus-5-5`, output was 3% shorter at the median for `/caveman` and 35% shorter for `/ultracave` than the `Answer concisely.` control. The run measured output length only, once per prompt, using the 3.1.0 rules; the rules have since changed. Caveman labels the result an example run, not a general claim.

The same documentation makes important limits explicit:

- The response skill reduces output only; it provides no input compression.
- Its added input cost has not been measured in the committed snapshot.
- Shorter output does not establish semantic or technical equivalence.
- Per-request or credit billing may not get cheaper when replies shrink.
- The fidelity harness checks selected properties such as negations, numbers, exact payloads, language, safety wording, and artifact boundaries, but Caveman says no reviewed fidelity snapshot is committed.

The evaluation design is still a useful pattern: compare the skill against both an unmodified baseline and a generic concise instruction, isolate host settings, keep prompts fixed, publish raw results and method, and include fidelity checks. The generic concise control distinguishes Caveman’s incremental effect from a model’s existing ability to answer briefly.

### 5. Lessons for our platform

1. **Model style as a bounded preference.** Keep it separate from immutable system policy, workflow definitions, authorization, and tool execution. This matches the runtime principle to enforce behavioral invariants through deterministic controls rather than prompt stuffing ([agent reasoning runtime](../discovery/03-agent-reasoning-runtime.md)).
2. **Protect exact facts at the right boundary.** Use structured output and deterministic validation when a downstream action depends on exact values. For ordinary prose, test representative preservation cases; do not treat a style instruction as an enforcement mechanism.
3. **Keep conversational voice distinct from artifacts.** A session may use terse chat while generated code, documentation, approvals, audit records, and external messages retain the format required by their consumers.
4. **Fall back to clarity deliberately.** Define the safety, irreversible-action, ambiguity, and ordered-instruction cases that require full prose, then return to the selected style afterward.
5. **Evaluate net value, not just output length.** Compare provider-reported input, cached input, output, and billed cost on paired tasks. Include the style prompt’s overhead, correctness checks, multiple runs, model/host versions, and workloads where answers are already short. Report cases where the style loses.

**Suggested acceptance cases:** preserve a negative condition and exact threshold; quote an error and command without edits; keep numbered recovery steps in order; use full prose for a destructive action; retain the user’s requested language; and write a requested documentation artifact in its required style. Measure answer length alongside fidelity and total provider usage.

### Sources

- [Caveman voice specification](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/caveman/SKILL.md)
- [Ultracave voice specification](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/ultracave/SKILL.md)
- [Caveman honest numbers and limitations](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/HONEST-NUMBERS.md)
- [Caveman evaluation methodology](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/evals/README.md)
- [Caveman Skills and Hooks documentation](https://docs.caveman.so/caveman/skills)
- [Caveman benchmarks documentation](https://docs.caveman.so/caveman/benchmarks)

## Pass 2: “Read less” — query-aware context reduction

### Executive summary

“Read less” is a pipeline, not one summarizer. Caveman combines format-aware structural compression, query-aware line selection, duplicate suppression, cost-aware compaction of older tool history, tool-catalog changes, and provider-specific cache or reasoning controls. Lossy content transforms archive the exact original first and expose a recovery reference.

The strongest architectural lessons for our platform are:

1. **Trim at the tool-result boundary, using the current task.** The line selector uses the ask and the preceding assistant tool call to decide which lines matter; it does not rewrite user or system prompts.
2. **Make “no transform” a valid, explicit outcome.** Exhaustive or vague asks, small payloads, unhelpful cuts, unsupported shapes, and failed recovery storage should leave the original intact.
3. **Treat compression, recovery, authorization, and cache stability as one contract.** A compact result is safe only when its source is recoverable to the same authorized principal and transformations do not unpredictably invalidate provider prefixes.
4. **Optimize provider-billed economics, not wire bytes alone.** Cache-write and cache-read prices make the 16.3% input-token reduction compatible with a reported 42.9% cost reduction in this particular benchmark.
5. **Keep every negative and fail-closed case in the report.** Dense code, full-file reviews, recovery calls, and regressions are part of the feature’s real behavior, not rows to exclude.

These are recommendations, not new platform decisions. This pass covers only “Read less” and the mechanisms described as part of that feature.

### Review basis and limits

- Reviewed the Caveman checkout at [`41d4d9afb04a62a4ced3285326998b44895493b1`](https://github.com/JuliusBrussee/caveman/tree/41d4d9afb04a62a4ced3285326998b44895493b1), including [`docs/technical/trim-2.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/trim-2.md), [`docs/technical/proxy-and-providers.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/proxy-and-providers.md), [`docs/technical/context-recovery.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/context-recovery.md), `engine/trim2/annotate.go`, the 32-task benchmark report, and its offline wire report.
- The live benchmark report says it was generated 2026-11-30, ran one trial per task, and used build ref `e3c0b656`. The inspected checkout is newer (`41d4d9a`); the benchmark report’s stated build ref is retained here rather than presenting its result as measured on the inspected revision.
- Benchmark values below are Caveman-reported, not independently reproduced. The live result is controlled benchmark evidence, not production traffic or customer billing. The offline wire counts are explicitly `inferred`.
- The checked-in `trim-2.md` limits section still says no quality benchmark is committed and that trim-2 has no real-session result. That statement conflicts with the newer 32-task report; keep the methodology and limitations synchronized across both documents.

### 1. Transform pipeline

**Structural compression.** The Engine detects common payload shapes—such as JSON, CSV/tabular data, logs, test reports, diffs, code, and configuration—and selects a format-aware compressor. In proxy `compress` mode, this runs alongside trim-2. The proxy compares eligible results and sends the smaller qualifying representation; a format-specific compressor can beat query-aware line selection when repetition or structure dominates.

For non-code line-oriented output, trim-2 must beat the structural result by at least 5% and 16 tokens to win. For code, it can replace query-agnostic body elision when it reduces the result, preserving relevant function bodies verbatim.

**Query-aware line selection.** `trim-2` is an embedded 3.57 MB pure-Go model that runs without network access. It scores lines using the human ask, payload shape, lexical and structural features, and surrounding context, then selects a verbatim subset in original order. It does not summarize or rewrite selected lines. Current Caveman documentation describes deterministic summaries for recognized omitted spans, such as log statuses, declarations, diff files, headings, or structured keys; these summaries report detected structure, not correctness of the omitted material.

The proxy derives each result’s query from the preceding human ask and the assistant tool call that produced that result. Parallel tool calls do not share query context, and tool results are not used to construct the query that trims them. `smart_max` uses a more conservative `balanced` policy for code and diffs, and the `max` policy for other eligible content. The selector leaves source and system prompts untouched.

**Fail-closed boundaries.** The documented selector passes through blank, vague, or exhaustive requests; small or oversized payloads; inputs already containing elision; cuts that do not clear a minimum benefit; and cases where the model or configured level is unavailable. Whole-file review and “continue” are examples that should keep the original. If the recovery store cannot accept the source, lossy output is not sent. These constraints prevent a universal “always summarize” rule from silently removing context the task explicitly requires.

### 2. History, repetition, tools, and provider behavior

- **Repeat suppression:** repeated runs of lines already present in earlier tool output can become a short reference. The proxy avoids small blocks and source-file reads; identical large tool results can instead become a pointer to the earlier copy. These are separate from ask-aware trim-2.
- **Aged history compaction:** older tool results can be compacted after they are no longer in the active working set. Caveman protects the four most recent tool results and small blocks, keeps headers and error/test evidence, and retains a query-scored excerpt plus a recovery handle. Provider-specific cache TTL and read/write prices determine whether rewriting an old prefix is worthwhile. The compacted decision is frozen for later turns.
- **Tool catalog reduction and deferral:** the catalog transformer shortens descriptions while preserving tool names and schema constraints, and defers MCP tool details where supported. Canonical ordering helps keep the prompt prefix stable. This changes what the model sees and discovers; it must not replace authorization filtering or remove required capabilities.
- **Provider-specific controls:** the `max` savings profile can enable prompt-cache TTL changes, clearing older thinking, lower effort on mechanical continuation turns, and low Gemini thinking on eligible tool-loop turns. These controls are provider- and request-specific, not equivalent to deleting context, and may be individually overridden.

These mechanisms have distinct controls. In particular, `caveman wrap` defaults to proxy `compress` mode, while a bare `caveman start` defaults to `record`; `record` forwards bytes unchanged. The `max` savings profile defaults in `compress` mode, but users can select `standard` or override individual optimizations. “On by default” therefore depends on how the proxy is started and configured.

### 3. Recovery, authorization, and cache invariants

Caveman Context Recovery (CCR) stores exact source bytes behind a reference. A lossy output is emitted only after its original has been stored. The agent can call `caveman_retrieve` when it needs details absent from the shortened view; recovery calls and their follow-up provider usage are counted in the live benchmark.

This is a recoverability mechanism, not an authorization mechanism. Caveman documents that CCR handles are not encryption or access tokens, the local store is not encrypted by default, and the local proxy assumes one trusted operator. Its store is capacity-bounded; when it cannot store a new original, the transform fails open to the original input. “The agent can recover it” is therefore conditional on the right store being available and the caller being allowed to access that original.

The proxy also stabilizes cache behavior: it remembers the replacement chosen for each original block and reuses it on later turns. Query-dependent decisions include the query in their cache scope, so a different task cannot reuse a cut chosen for an earlier ask. Old-history compaction is a deliberate exception to preserving the exact prefix; the proxy performs it only when the expected cache benefit exceeds the rewrite cost.

For our platform, context recovery must be bound to tenant, principal, run, source version, and policy. A model-visible handle must never act as a bearer credential. Record the original source, transformation and version, query basis, retained/elided units, recovery attempts, and authorization decision. Apply the same ACL and retention policy on recovery as on the original source, with encryption, audit, quotas, and cleanup defined separately.

### 4. Reported benchmark and claim boundaries

The live Claude report compares direct requests with Caveman `trim-2 smart_max` across 32 tasks: 27 software tasks and five non-SWE knowledge-work tasks. It reports:

- **Exact-quality gate:** 32/32 passed in each arm, under the benchmark’s task-specific checks.
- **Provider input:** 2,447,108 → 2,047,020 tokens, a reported 16.3% reduction. The report’s 95% bootstrap interval (5.1%–26.6%) is for this input-token reduction.
- **Cost:** $1.6615 → $0.9482, a reported 42.9% reduction.
- **Cache writes:** 497,432 → 212,966 tokens, a reported 57.2% reduction. The accompanying offline gate estimates wire output fell 85.7%, from 307,140 to 43,972 `o200k_base` tokens.
- **Recovery and cache:** three recovery calls were included in the live usage and cost totals; no Caveman cache busts were reported. The offline gate reported 32/32 invariant passes and zero cross-session cache poisoning, with p50/p95 latency of 51/181 ms versus 6/15 ms for direct.

The difference between input-token and cost reductions is explained by cache economics in this run: system/tool prefixes were warm reads, while fresh tool results incurred cache-write pricing. It is not safe to extrapolate this ratio to a different provider, cache state, model, task mix, or billing plan.

The report also preserves losses and overhead: its exhaustive full-file review control cost 2.5% more with Caveman; legal and finance tasks used more input tokens after recovery, even though their reported costs fell. The offline wire gate’s 32/32 invariant result and 85.7% token estimate are not provider usage or a standalone proof of answer quality. One trial per task and passing task-specific gates do not establish universal equivalence or production savings.

### 5. Lessons for our platform

1. **Build a governed context-transform stage.** Keep source-of-truth data unchanged. Transform only a model-bound copy after authorization and context assembly; retain a provenance link to the exact source revision.
2. **Use query-aware selection only where the task allows omission.** Whole-file review, enumeration, exact quoting, and exhaustive comparison need explicit no-trim paths. A weak query or low-confidence selector should return the original, not guess.
3. **Treat recovery as part of the product contract.** Expose which content was omitted and how to request it. Scope and authorize each recovery call, and test store-full, expired-source, revoked-access, and cross-tenant cases.
4. **Preserve request-prefix stability deliberately.** Version transforms, scope cached replacements by content and query, freeze already-decided blocks, and account for the provider’s cache TTL and price model before rewriting history.
5. **Separate exact provider evidence from inferred local metrics.** Report input/cache/output tokens and actual provider cost where available. Label offline tokenizer counts as estimates; publish the model, host, cache conditions, task mix, recovery overhead, repeated trials, and all failed or no-op cases.
6. **Keep tool discovery and authority separate.** A smaller or deferred tool schema is a prompt optimization, not permission to call a tool. Filter by current authorization first, preserve the complete required schema, and re-authorize on invocation.

**Suggested acceptance cases:** a query-specific code read keeps the edited function and its guards; a whole-file request passes through unchanged; an error line survives log pruning; a result from one parallel tool call does not influence another’s selection; a recovery after ACL revocation is denied; repeated inputs preserve stable cache prefixes; and provider cost accounting includes cache writes, recovery calls, and failed-closed rows.

### Sources

- [Caveman “Read less” overview and benchmark table](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/README.md#read-less-429-cheaper-sessions)
- [trim-2 design, operating points, and boundaries](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/trim-2.md)
- [Proxy compression, cache, history, and provider behavior](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/proxy-and-providers.md#compress-mode-in-50)
- [Context Recovery contract and limits](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/context-recovery.md)
- [32-task live Claude report](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/benchmarks/trim2-bench/results/claude-REPORT.md)
- [32-task offline wire report](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/benchmarks/trim2-bench/results/offline-REPORT.md)
- [Benchmark reproduction method](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/benchmarks/trim2-bench/README.md)
- [Caveman Engine documentation](https://docs.caveman.so/caveman/engine)

## Pass 3: Auto — adaptive model and effort routing

### Executive summary

Auto is an explicit model-picker choice. When a signed-in user selects it, Caveman’s local proxy asks Caveman Cloud to choose a model and reasoning effort for each human turn. The router can keep the request on its baseline model, select another approved pool model, or use a configured local or Cloud provider target. A bounded fallback keeps the request usable when routing is disabled, unavailable, or rejects a candidate.

The architectural lessons for our platform are:

1. **Keep the user in control of routing.** Explicitly selecting Auto is different from silently moving named-model traffic.
2. **Treat routing as a policy decision over a constrained pool.** Candidate eligibility, credentials, provider capabilities, cost, quality, latency, and fallback behavior must be explicit.
3. **Model effort separately from model identity.** Caveman’s reported savings come mostly from lowering Opus effort, not from switching to cheaper models.
4. **Minimize and disclose routing data.** Auto sends task excerpts and request facts to Cloud; a request routed to a Cloud-hosted model sends the full request there.
5. **Do not claim quality parity from an interim point estimate.** The 85-task run is incomplete, one attempt per task, and its quality interval includes meaningful losses.

These are recommendations, not new platform decisions. This pass covers only Caveman’s Auto routing feature.

### Review basis and limits

- Reviewed the Caveman checkout at [`41d4d9afb04a62a4ced3285326998b44895493b1`](https://github.com/JuliusBrussee/caveman/tree/41d4d9afb04a62a4ced3285326998b44895493b1), including [`docs/AUTO-BENCHMARK.md`](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/AUTO-BENCHMARK.md), the Auto routing stage in `proxy/internal/gateway/route.go`, its Cloud request in `proxy/internal/cloudlink/link.go`, the provider dispatch in `proxy/internal/gateway/route_pool.go`, and the CLI module registry.
- The benchmark report is dated 2026-10-03, covers 85 of 169 tasks, and used router build `3c0841c`. The raw task trajectories are not in the repository. The report says the current service has not been re-measured.
- The [current hosted-router documentation](https://docs.caveman.so/guides/model-routing) also describes approved pools, baselines, quality gates, policy versions, backtests, and staged route rules. That hosted product documentation is not evidence that the benchmarked local Auto router had those controls.

### 1. User-facing behavior and routing lifecycle

The CLI’s `routing` module adds the synthetic `caveman-auto` model to supported agent pickers when the user is signed in and routing is enabled. Requests naming a normal model are not sent for a routing decision. `caveman off routing` stops the route asks.

The proxy replaces the synthetic model with a provider-specific local fallback before dispatch; the literal `caveman-auto` ID never reaches an upstream provider. Current fallbacks are `claude-sonnet-5-5` for Anthropic and `gpt-6.1-sol` for OpenAI. Auto routes only supported Claude Messages and OpenAI chat/Responses requests to the providers’ own API origins. Unsupported origins or providers do not get an invented route.

The Cloud decision starts in parallel with local request compression and has an 800 ms route budget. A timeout, Cloud outage, invalid response, disabled module, stale login, or unavailable candidate leaves the request on its fallback. After a transient Cloud failure, the proxy may keep the session’s last working model to preserve its warm provider cache. A decision is reused through that ask’s tool loop, so one task does not switch models between tool calls.

This is a valuable separation: Cloud advises the route; the local proxy enforces the supported provider/model contract and owns the final dispatch. Cross-provider targets use a separate credential and request translation path. A target sent through Caveman Cloud is a different boundary: the Cloud gateway receives and serves the full request.

### 2. Routing data and privacy boundary

For the routing decision, the proxy does **not** send its complete request body. It extracts and bounds:

- The latest human turn, the prior human turn, and the end of the last assistant reply. Current implementation limits these fields to 128 KiB, 16 KiB, and 16 KiB respectively, with a 256 KiB total route-request limit.
- Candidate model IDs and eligible provider-pool entries.
- Tool names, endpoint type, declared reasoning effort, selected request labels, and cache TTL.
- Context/tool counts, an image-present flag, count of tool errors, and the previous request’s model, effort, token/cache usage, age, and compaction status.
- Opaque per-session and parent-session state returned by Cloud.

Attached text that the agent includes in the latest user turn can therefore be part of the routing excerpt. The README says that on the Free plan Caveman may retain Auto’s routing data to improve routing. This is an intentional data-egress surface, not local-only inference.

The actual provider request has a separate path. A request kept on the baseline or sent to another provider login goes to that provider using its credential. Only a request whose selected target is a Caveman Cloud model sends the full model request—including system prompt, tool results, and code—through the Cloud gateway. The CLI usage-telemetry switch is separate: `caveman off routing` stops Auto asks, while `caveman telemetry off` or `DO_NOT_TRACK=1` controls usage telemetry.

The current hosted-router docs describe additional control-plane patterns: admins approve model pools, set a fallback baseline and quality/cost preference, publish versioned policies, inspect route outcomes, and backtest or canary named-model rules. Keep this distinction visible if adopting these ideas; a local agent choosing Auto and an organization publishing rules over production traffic are different control surfaces.

### 3. Model, effort, and provider constraints

Auto chooses both model and effort. In the benchmark’s Claude-only pool, routing used Opus at medium effort for 87% of requests, Opus at high effort for 8%, and Sonnet for 5%. The wide pool used Opus medium for 85%, Opus high for 9%, Sonnet for 3%, and DeepSeek V4.1 Flash for 3%. The report attributes most savings to lowering effort on Opus, not model substitution.

The integration constrains the eligible model IDs and falls back if Cloud returns a model outside the allowed OpenAI set. Effort values are validated against a known set and fitted to the target provider’s supported levels; unsupported effort data is not guessed. The local proxy uses provider-specific per-message effort marks where supported so changing effort does not rewrite a cached conversation prefix. Stateful request chains that cannot safely change model mid-chain are not routed.

These safeguards are important because models are not interchangeable endpoints. A cross-provider choice can change tool calling, reasoning formats, streaming behavior, context limits, cache semantics, and credential ownership. Provider translation and compatibility need independent tests; a model name being in a pool does not prove that the request contract is compatible.

### 4. Reported benchmark and claim boundaries

The interim benchmark compares the same coding agent on the same 85 paired tasks:

| Setup | Resolved | Cost per attempt | Median wall time |
|---|---:|---:|---:|
| Opus 5.5 at xhigh for every request | 44.3% | $7.83 | 35.2 min |
| Auto, Claude pool | 43.7% | $3.59 | 15.9 min |
| Auto, wide pool | 42.9% | $3.47 | 16.7 min |

These are router-catalog **list-price** estimates, not provider invoices. Against the xhigh baseline, Claude-pool Auto’s paired resolve difference is −0.5 points, with a 95% interval of −6.8 to +5.7; the wide-pool result is −1.4 points, with an interval of −8.9 to +6.0. The evidence cannot establish non-inferiority or equivalent quality. The run has one attempt per task and covers only about half the suite. On SWE-Interact alone, Auto is six points behind, though that interval also includes zero.

The README’s “0.46× cost” result is therefore specific to comparing Auto against always using Opus 5.5 at xhigh. The report explicitly says that savings should be smaller against Opus at medium effort, but that comparison was not measured. The benchmark also reports fewer timeouts under Auto (one versus nine); this remains a result of this sample, not a general latency guarantee.

### 5. Lessons for our platform

1. **Make automatic routing an explicit, reversible choice.** Preserve named-model behavior; show when routing is enabled, which data leaves the platform, and how to disable it.
2. **Define a versioned routing policy.** Specify the candidate allowlist, baseline, maximum price/latency, quality floor, provider compatibility, user or workflow overrides, and exact fallback behavior. Require authorization for pool membership and credentials.
3. **Keep a decision receipt.** Record requested and selected model, effort, policy version, route reason, fallback/degradation status, provider-reported usage, cache behavior, latency, and decision ID. Keep predicted savings separate from measured billing.
4. **Separate route metadata from prompt payload consent.** Minimize the ask features sent to a router; set retention and improvement-use defaults explicitly; keep route opt-out distinct from unrelated telemetry settings.
5. **Preserve session and cache consistency.** Decide once per human turn, constrain stateful chains, preserve provider cache prefixes when adjusting effort, and never retry a request on another provider after bytes may have been delivered unless the request is provably unsent or idempotent.
6. **Evaluate effort and model routing independently.** Compare against realistic baselines, including the same model at medium effort. Use repeated paired tasks, task-specific quality gates, actual provider usage/cost, latency and timeout measures, and enough samples to rule out unacceptable quality loss. Roll out gradually and retain a tested rollback path.

**Suggested acceptance cases:** routing disabled while Auto remains in an old picker; Cloud timeout before and after a previous model switch; unsupported model or effort returned; tool loop with several requests; stateful Responses continuation; a cross-provider request with tools and streaming; cancellation after upstream dispatch; and a user prompt containing attached project instructions. Verify fallback, no mid-turn switch, no duplicate execution, route data disclosure, and correct measured-versus-inferred cost labels.

### Sources

- [Caveman Auto overview and privacy statements](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/README.md#auto-046x-the-cost-of-opus-at-xhigh-interim)
- [Auto benchmark methodology, results, and limits](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/AUTO-BENCHMARK.md)
- [Auto route request contract](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/proxy/internal/cloudlink/link.go)
- [Local model fallback and routing stage](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/proxy/internal/gateway/route.go)
- [Provider dispatch and credential boundary](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/proxy/internal/gateway/route_pool.go)
- [Current hosted model-routing documentation](https://docs.caveman.so/guides/model-routing)

## Pass 4: Blocks — reusable, verified code

### Executive summary

Blocks treats a useful agent-written script as a reusable repository asset instead of disposable chat output. It adds a small index to the repository’s agent instructions, hints when an agent appears to be rewriting a matching script, and provides a CLI to run, test, and maintain the reusable Python blocks. The code, examples, and generated index travel with the repository; the team can review changes in the same pull request as other code.

The strongest platform lessons are:

1. **Promote repeated behavior into executable, versioned assets.** A runnable block has a stronger contract than prose instructions alone.
2. **Make reuse discoverable at the right moment.** A one-line hook hint is less disruptive than rewriting or denying the agent’s command.
3. **Keep the unit small and repository-scoped.** A parameterized script plus a compact instruction index can be shared through normal version control.
4. **Separate verification from security.** Examples and hashes catch drift; declared effects and output limits help, but do not sandbox arbitrary code.
5. **Measure net task benefit.** Smaller command outputs can reduce context, but the index, block invocation, and maintenance also have costs.

### 1. What Blocks stores and how it is used

`caveman-blocks init` creates a `.blocks/` directory, a repo policy file, and generated index content in the managed section of `AGENTS.md` (or imports where configured). The short rules tell agents to check the index, parameterize inputs, return a small JSON answer, make scripts idempotent, and compose existing blocks. The block files and index are committed with the repository, so collaborators inherit them on checkout.

Each block is currently a single Python file with a TOML metadata header: name, summary, parameters, declared effects, example invocation, expected output keys, and optional match patterns. The CLI runs it with parameters and expects one JSON object. The index lists only active blocks with a matching verification stamp. `verify` runs the example and stamps the content hash; `lint` checks metadata and source conventions; `sync --check` detects stale generated instructions. The optional CI workflow runs these checks on pull requests, using the base branch’s policy for allowed effects.

Blocks complements skills and natural-language instructions rather than replacing them: instructions describe when to use a block, while a block is executable code with inputs and output. This makes reusable procedures directly testable and easier to detect when they have changed.

### 2. Discovery and lifecycle

There are two discovery paths:

- `caveman-blocks scan` reads supported agent transcripts already on the machine, extracts and groups repeated inline-script shapes, and reports which first-party blocks might cover them. The scan can run before repository setup.
- After `hooks install`, the shell hook looks for inline Python scripts and selected structured-file reads. A matching indexed block produces a short hint to run it next time. Longer repeated script shapes can be captured as local candidates and later promoted by the agent.

The hook is deliberately advisory: it does not deny or rewrite the command. It avoids capturing file-edit scripts, and on supported harnesses it adapts to where that harness can display the hint. The hook is installed in user-level harness configuration, not by repository configuration; a clone cannot install the hook just by containing `.blocks/`. Blocks is therefore a repository asset with a machine-local discovery layer.

Caveman integrates Blocks as a separate `scripts` module and packages its external binary in Caveman CLI releases. The Blocks release and checksum are pinned and included in Caveman’s signed module manifest. This is a useful distribution pattern for optional tools: pin and verify the external binary, keep its lifecycle explicit, and do not rely on an unverified runtime download.

### 3. Verification, safety, and data boundaries

The runner limits returned stdout to 2 KiB, spills oversized output to a local state directory, rejects path parameters outside the repository, and checks declared `network` or `external` effects against policy committed at `HEAD`. CI reads the policy from the base branch, so a pull request cannot grant itself those effects. A content hash binds the verification stamp to both the block and its fixtures; a changed file no longer appears as verified in the generated index.

These are integrity and hygiene controls, not a sandbox. Blocks explicitly says that there is no sandbox in v0. A repository author controls the block and its metadata; a block can lie about its effects, and direct `python3 .blocks/name.py` execution bypasses the runner. Treat a block from an untrusted repository like that repository’s other executable code. For a production platform, use code review/ownership and a real isolation boundary where needed; do not infer safety from a green example or a declared `read` effect.

The hook stores captured script text in a per-repository state directory outside the checkout, after applying a secret scrubber; `scan` reads existing local transcripts and reports locally. Script text is not included in Blocks telemetry. Usage telemetry is enabled by default after a disclosure and sends counts, a pseudonymous install ID, OS, and IP address; it does not send user scripts, paths, repository names, or names of user-created blocks. Fixed first-party block names may be included in usage events. `caveman-blocks telemetry off` opts out, and the Caveman CLI’s `caveman telemetry off` also turns Blocks telemetry off. Local storage and heuristic scrubbing still mean that captured scripts deserve normal local-data protection.

### 4. Evidence and limits

The Caveman README’s examples report tokens in command output, not end-to-end session savings:

| Example | Raw output | Agent’s ad hoc command | Block output |
|---|---:|---:|---:|
| `go test -v ./...`, 326 tests | 10,561 | 397 (`| tail -20`) | 76 (`test-summary`) |
| 1.4 MB JSON file | 251,893 | 236 (heredoc) | 227 (`json-peek`) |
| 366-line Go file | 3,111 | 250 (`grep -n`) | 489 (`grep-defs`) |

The README says token counts use `o200k_base`. These examples show that concise, task-shaped output can beat dumping raw data, but they do not measure total task quality, elapsed time, or prompt costs from the instruction index. One example (`grep-defs`) returns more tokens than the bare grep it replaces, which is an important counterexample.

The “394 rewrites in one week” figure comes from one developer’s machine across 32 sessions, not a representative population. The cited Purdue study reports up to 9.57% of task cost spent regenerating scripts in its studied setting; that estimate should not be applied directly to our users. Blocks’ own README says hint-follow rates and whole-session savings have not yet been measured. Its current release is pre-release `v0.1.0-rc.5`, Python-only, and has no sandbox; the README flags Codex and Cursor hooks as not live-validated and calls Copilot CLI and Gemini CLI future work, so treat harness coverage as prerelease.

### 5. Lessons for our platform

1. **Create a shared home for verified procedures.** Store reusable automation with the project it serves, expose a compact index to agents, and use normal reviews and version history for changes.
2. **Use gradual promotion.** Start with curated high-frequency helpers; observe repeated local behavior; suggest promotion only when the pattern recurs. Keep one-off work as one-off work.
3. **Prefer advisory discovery.** A narrow, fast hint at the tool boundary can improve reuse without silently changing user commands. Keep hooks bounded and fail-open so discovery cannot block normal work.
4. **Give every block a clear contract.** Define parameters, output schema, effects, and an executable example. Make verification deterministic and keep generated instructions in sync with the code.
5. **Treat effects and provenance as governance signals, not containment.** Use review ownership, trusted-source rules, committed policy, and isolated execution for untrusted or high-impact automation.
6. **Keep prompt and telemetry costs visible.** Limit index size, favor on-demand details, and measure full-session tokens and task outcomes against both raw output and the agent’s simplest existing command. Retire blocks that do not improve the full workflow.
7. **Protect locally captured history.** Make capture opt-in or clearly disclosed, scrub before persistence, keep raw scripts out of telemetry, define retention and deletion, and test that hooks cannot write through repository-controlled paths or symlinks.

**Suggested acceptance cases:** a block whose fixture or code changes after verification; a CI pull request that tries to grant itself `network`; a symlink under `.blocks/`; an output exceeding the cap; a secret in a captured heredoc; repeated scripts that are actually file edits; no matching block; a hook timeout or malformed harness payload; and a block that is larger than the command it replaces. Verify that normal commands still run, untrusted effects remain gated, and token savings include index and invocation overhead.

### Sources

- [Caveman Blocks overview and examples](https://github.com/JuliusBrussee/caveman/blob/main/README.md#blocks-code-mode-script-written-once)
- [Blocks architecture and data flow](https://github.com/caveman-ai/blocks/blob/main/docs/ARCHITECTURE.md)
- [Block format, validation, and effect declarations](https://github.com/caveman-ai/blocks/blob/main/docs/FORMAT.md)
- [Hook contract and transcript capture](https://github.com/caveman-ai/blocks/blob/main/docs/HOOK.md)
- [Blocks CI workflow and policy behavior](https://github.com/caveman-ai/blocks/blob/main/docs/CI.md)
- [Blocks telemetry contract](https://github.com/caveman-ai/blocks/blob/main/docs/TELEMETRY.md)
- [Blocks thesis and empirical caveats](https://github.com/caveman-ai/blocks/blob/main/docs/THESIS.md)
- [Caveman CLI module registration](https://github.com/JuliusBrussee/caveman/blob/main/packages/cli/src/modules/registry.ts)
- [Caveman CLI release packaging for Blocks](https://github.com/JuliusBrussee/caveman/blob/main/docs/PACKAGE_RELEASES.md)

## Pass 5: Learn — local diagnostics with consent-gated fixes

### Executive summary

`caveman learn` is a local profiler for agent setup and session history. It reads supported agents’ transcripts and configuration files already on the machine, estimates where context goes, and ranks findings by recurring or forward-rate token volume. It presents a local Setup Score, a terminal summary, and HTML/JSON reports. The analyzer does not edit the setup or send its analysis to a service.

`caveman learn implement` is a separate, explicit action path. It opens Claude Code or Codex with a dedicated skill, shows proposed changes one at a time, and asks before each edit. It then measures the token change and reverts a mechanical fix that fails the net-token-negative gate. Some behavioral changes are not mechanically applied; procedure distillation uses a user-run holdout instead.

The useful patterns for our platform are:

1. **Keep local observation, diagnosis, and mutation as separate stages.**
2. **Attach evidence basis and caveats to every estimate.** Do not turn token counts into bills or causal savings.
3. **Classify recommendations by actionability and risk.** A measured habit is not the same as a safe mechanical fix.
4. **Ask for consent per diff, then verify the exact outcome.** Do not make a report itself an implicit permission to edit.
5. **Treat agent handoff as a new data boundary.** Local-only analysis does not mean the report stays local after it is read by a hosted coding agent.

### 1. Data sources and analysis

The analyzer walks local history from supported sources: Claude Code, Codex, Gemini CLI, OpenCode, Aider, and Pi. Aider is off unless `CAVEMAN_AIDER_ROOT` is configured; unsupported agents such as Cursor and Windsurf are not included. It also reads relevant instruction, skill, hook, plugin, MCP, and memory files. Some findings additionally use local proxy usage rows or commit timestamps. Users can narrow the date window and session sources, or filter sessions by repository.

It combines static setup costs with behaviors found in transcripts. Examples include repeated context, oversized always-loaded instructions, unused skill descriptions, overloaded context windows, repeated tool/error loops, rereads, cache churn, subagent use, and memory-file health. Findings are sorted by forward token rate or historical tokens, with evidence, a suggested action, and a class:

- `reducible`: a mechanical fix exists and must pass a net-token-negative check.
- `recurring_context`: text is re-established in multiple sessions; a possible fix is a Caveman memory offload.
- `behavioral`: a measured pattern, not a command to change behavior.
- `load_bearing`: setup considered needed; never edited by the implementation skill.

The Setup Score is a local setup-leanness score from 0 to 100. It applies capped penalties for config tax, turns using more than half the context window, unused skill descriptions, and subagent pressure. It is not money, billed usage, or the separately calculated Cloud Cave Score. The terminal/TUI withholds the score until recurring text is seen across at least three sessions; JSON still includes it.

### 2. Evidence and reporting boundaries

The plan uses schema `caveman.learn.v1` and declares `basis: "inferred"`. It may combine transcript arithmetic, offline `o200k_base` token counts, provider-reported usage fields, assumed context-window sizes, and dated public price data. Missing model prices are marked `unpriced`; published-rate cost for the scanned window is not an invoice, a future projection, or the amount a fix would save. Even a directly recounted file is not proof of improved agent task quality.

The report keeps forward-rate observations (for example, tokens loaded each message) separate from historical totals. Its own documentation says instruction costs describe the current setup, not tokens already wasted. It also labels limitations such as missing session history, unsupported sources, assumed context windows, and incomplete measurements. Savings are stored by evidence method and are not blended across rungs; the report preserves regressions and confounders.

This distinction is important because the public Caveman README marks `caveman learn` as **“Not yet” measured**. Its analysis can rank observed costs, but that is not evidence that the suggested fixes improve end-to-end task success or save money in practice.

### 3. Local privacy and persistence

The analysis runs locally and reads transcripts that can contain prompts, code, and tool results. The docs say it sends nothing. Report files are created with mode `0600`; reports and snapshots, config/history records, and sink data are stored under `$CAVEMAN_HOME` (default `~/.caveman`), not in the project by default. A normal `caveman learn` also persists config snapshots and findings in its local database, creates report files, and writes memories for reducible findings into Caveman’s local memory store. Thus “read-only” means it does not rewrite user setup files; it still has local persistence side effects.

`learn implement` changes the privacy boundary: the selected Claude Code or Codex agent reads the local report and files through its normal agent workflow. That may send relevant content to the configured model provider. A product built on this pattern should distinguish local analysis consent from consent to share evidence with an agent service, and show which files or findings will be handed off.

### 4. Consent loop and change verification

The CLI handoff installs the `caveman-learn` guide if missing, then launches Claude Code or Codex with instructions to read the current JSON report. The skill directs the agent to show ranked findings, work only on findings the user selects, propose one concrete diff with before/after token counts, and ask yes or no before each edit. The agent applies approved changes with its normal file tools rather than the analyzer writing files directly.

After an edit, the skill directs the agent to remeasure. If a mechanical edit does not reduce tokens per turn, it directs the agent to revert it. Memory offloads additionally require a successful recall and a pointer back to the content; failure to establish that path also calls for a revert. `load_bearing` findings are not to be touched. Repeated procedures are treated differently: adding a skill has recurring prompt cost, so the feature starts a holdout experiment rather than claiming that a short-term file recount proves a net saving.

The consent and rollback protocol is expressed through the installed skill and launch prompt, not a separate file-write approval service; the CLI runtime test checks that the prompt asks before every edit. A stricter platform should enforce approval at the tool/action boundary instead of relying on the agent to follow instructions.

An applied-fix ledger records later observations and provenance. Deterministic recounts, controlled on/off holdouts, and uncontrolled before/after observations have different confidence levels. The docs define a separate `counterfactual_replay` rung, but the skill notes that no current command produces that row yet. The skill forbids summing evidence rungs into one headline, reporting a regression as a win, or calling inferred numbers verified.

The token gate is valuable but narrow: fewer tokens do not prove that the agent still follows the user’s instructions or produces correct work. In a platform implementation, require functional checks and user review for changed behavior, and use holdouts for changes whose benefit and cost occur in different sessions.

### 5. Lessons for our platform

1. **Build a local evidence pipeline before building an optimizer.** Define supported sources, collection windows, file access, and source-specific limitations. Make “no data” different from a measured zero.
2. **Make every finding auditable.** Show the source, time window, evidence, assumptions, and whether a number is inferred, provider-reported, or directly recounted. Use a typed JSON contract as well as a readable report.
3. **Separate volume, rate, cost, and savings.** Keep historical tokens, tokens per message/day, list-price estimates, and attributed savings in different fields. Never project a scanned window or imply that deleting context returns its full cost.
4. **Gate edits by class and consent.** Offer mechanical, reversible diffs one at a time; keep load-bearing and behavioral findings read-only; use experiments for changes with recurring trade-offs.
5. **Verify after mutation and preserve a rollback path.** Recount exact inputs, check required recall or links, record the before/after and file provenance, and revert a failed gate.
6. **Treat privacy as a two-stage contract.** Local analysis can read sensitive local history without uploading it; model-assisted implementation must separately disclose the normal provider data flow.
7. **Evaluate recommendations on task outcomes, not only token volume.** Track errors, completion, latency, context use, and user acceptance alongside token deltas. Keep control groups where the cost is paid on every session but benefits appear only sometimes.

**Suggested acceptance cases:** no local transcripts; a mix of supported and unsupported agents; an unknown model window or unpriced model; a repeated behavior with insufficient sample size; a `load_bearing` finding; a proposed edit that fails the token gate; a memory offload with a missing recall target; a report with `unpriced` values; a regression after an applied fix; and a user declining one diff while approving a later independent diff. Verify that missing evidence is explicit, no unapproved edit occurs, and each claimed outcome retains its evidence basis.

### Sources

- [Caveman Learn overview and current measurement status](https://github.com/JuliusBrussee/caveman/blob/main/README.md#smaller-rocks)
- [Learn data sources, findings, privacy, and consent loop](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/learn.md)
- [Accounting and evidence rules](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/accounting-and-evidence.md)
- [Local Learn planner and inferred-basis contract](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/store/learn.go)
- [Learn report types and evidence fields](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/store/learn_types.go)
- [Consent-gated Learn skill](https://github.com/JuliusBrussee/caveman/blob/main/skills/caveman-learn/SKILL.md)
- [CLI agent handoff implementation](https://github.com/JuliusBrussee/caveman/blob/main/packages/cli/src/index.ts)
- [CLI handoff runtime tests](https://github.com/JuliusBrussee/caveman/blob/main/packages/cli/tests/learn-implement.runtime.mjs)

## Pass 6: Warm cache — cost-aware prompt-cache keepalive

### Executive summary

Caveman’s `waste-fixes` module can keep an eligible Anthropic prompt-cache entry alive while an agent pauses. After a successful request, the local proxy may replay the exact upstream request with `max_tokens: 0` shortly before the provider cache expires. The replay has no generated output, but it is still an upstream request with input usage and cost. The next real request can then read the cached prefix instead of paying to write it again.

The important distinction is that this is a **predicted cost trade-off**, not a free cache refresh or a proven saving. Caveman decides whether and how many warms to send from model prices, the request’s observed cache usage, cache lifetime, and a return-time model. Its default return-time table was built from one user’s Claude Code history, then blended with local gap counts. The public README marks this feature “Not yet” measured.

### 1. Eligibility and lifecycle

Warming follows the `waste-fixes` module, which is on by default. `caveman off waste-fixes` disables it; `CAVEMAN_CACHE_WARM=off` (also `0`, `false`, or `no`) is a process-level kill switch.

The proxy only considers a completed successful Anthropic Messages request sent to Anthropic’s own API origin. It needs one supported, consistent cache lifetime (`5m` or `1h`), complete provider usage, and a known model price. It skips requests that cannot safely be replayed with zero output or whose cache key/lifetime is ambiguous—for example, message-thread continuations, enabled thinking, forced tool choice, JSON output formatting, mixed cache lifetimes, or a cache write whose observed lifetime disagrees with the request markers. Other providers and Anthropic-compatible gateways are not warmed.

For eligible traffic, the warm body preserves the request bytes except that `max_tokens` becomes `0` and streaming is turned off. This preserves the prefix the provider cached; unsupported request shapes fail closed rather than risk a different cache key or stray provider-side work. A stream’s next real request cancels its scheduled warm chain. A subagent’s chain is tracked separately from its parent session.

The first warm is planned at 90% of the cache lifetime (4.5 minutes for a five-minute cache, 54 minutes for a one-hour cache), with early-only jitter. The planner considers a chain for at most 60 minutes after the real request. It caps concurrent warms, retries briefly if a real request is in flight, and stops on provider errors or when the warm no longer reads cached input. Rate limits and overload responses pause warming for that credential. The warm runs asynchronously; it does not hold the user’s next agent request.

There is a second, distinct “warm” in the code: the Cloud link may send a bodyless keepalive to wake its route engine. That does not replay a prompt or warm Anthropic’s model cache; do not merge its behavior or costs with this feature.

### 2. Cost policy and local adaptation

The planner estimates two values from the actual response usage and dated catalog prices:

- The cost of a cache miss: rewriting the cached prefix rather than reading it.
- The cost of a warm: reading the prefix again, plus the uncached input tail.

It uses an optimal-stopping plan across future warm opportunities and sends a warm only when its estimated value, including later warms it commits to, is positive. Classes distinguish main session versus subagent, tool-use versus end-of-turn response, and five-minute versus one-hour TTL. The policy also accounts for the estimated share of cache misses that would actually be paid after a return; compaction, model switches, and streams that never return cannot automatically be counted as avoided writes.

The embedded prior is a 30-second-bin return-time table covering up to two hours. Its provenance says it was computed from Claude Code transcripts for **one user**, with 6,278 streams and 364,048 transitions from 2026-08-30 through 2026-10-08. It contains aggregate probabilities, not prompts, paths, session IDs, or token counts. The proxy updates that prior from its own stream gaps using counts in `$CAVEMAN_HOME/cache-warm-gaps.json`; 100 pseudo-observations keep the prior influential until local evidence accumulates. The file stores only per-class, per-bin counts and is written atomically with mode `0600`.

This makes the policy adaptive without retaining raw transcripts, but it also qualifies the product claim: before enough local observations exist, “your history” includes a shipped prior derived from one person’s behavior. Its fit for different users, workloads, and provider plans is not established by the table’s large transition count alone.

### 3. Data, cost, and reporting boundaries

The warm re-sends the prior prompt body and upstream credential to the same Anthropic API origin; the proxy holds the request and credential in memory only while a warm may still be sent, and does not persist or log their contents. It does not send the prompt to Caveman Cloud. This is nevertheless a second transmission of potentially sensitive prompt/context content to the provider, so platforms should disclose and bound it separately from routing or ordinary agent turns.

Each warm is recorded with its provider usage, status, model, and `cache-warm` optimizer ID. `caveman stats` reports the number of warms separately; their tokens and spend remain in totals, while agent request counts, session usage, receipts, and exported spans exclude them. The accounting explicitly books no savings for a warm. A cache hit on the warm itself is observable, but the system cannot observe the counterfactual—whether the next real request would otherwise have missed and rewritten that prefix.

For API-key traffic, recorded provider usage is priced with the available catalog rates. Subscription/API-equivalent values are separate from marginal cash spend. Neither a listed warm count nor a warm cache read is evidence that the feature lowered a bill.

### 4. Evidence and limits

- The README labels warm cache **“Not yet” measured**; no end-to-end benchmark or controlled result in the reviewed materials establishes net savings.
- The return-time prior is a useful starting signal, not a representative population model. It is an aggregate from one user’s Claude Code sessions; local counts gradually adjust it.
- The break-even calculation depends on complete provider usage, an eligible cache TTL, known prices, and a reliable relationship between observed past return gaps and the user’s next pause. A wrong prior can spend more on warms than it saves on later cache reads.
- The feature is Anthropic-specific and limited to replay-safe Messages requests. Unsupported providers, ambiguous cache layouts, missing usage/prices, and API compatibility layers are intentionally excluded.
- Stats makes the extra provider usage visible, but “the cache warmed” and “a future miss was avoided” are different outcomes. The latter is not directly observed.

### 5. Lessons for our platform

1. **Make background work opt-out and bounded.** Tie keepalive to a live session, stop it when real activity resumes, cap its horizon/concurrency, and expose an immediate kill switch.
2. **Use a break-even policy, not a fixed timer.** Compare warm cost with expected avoided miss cost using the target provider’s actual cache semantics, observed usage, and known price. Decline to act when evidence is incomplete.
3. **Replay only when cache identity is preserved.** Use provider-specific adapters and explicit eligibility rules; change only fields proven not to alter the cached prefix. Fail closed on stateful or ambiguous request forms.
4. **Separate observed behavior from shipped priors.** Record model provenance, cohort, sample window, and local adaptation strength. Do not describe a single-user prior as individualized prediction.
5. **Account for the work, not the hoped-for benefit.** Record every background request, cache outcome, token usage, rate-limit response, and cost. Keep costs in totals and show them separately from user-request metrics; do not book avoided writes without a counterfactual.
6. **Protect replayed prompt data.** Keep raw requests ephemeral, redact credentials and content from logs, send only to the same authorized provider, and make the second transmission visible to users.
7. **Evaluate against no warming.** Use representative users and workloads, randomized or paired sessions, 5m and 1h cache paths, actual provider usage/cost, return behavior, and error/rate-limit outcomes. Include the subscription-equivalent versus actual-billing distinction.

**Suggested acceptance cases:** disabled module and environment kill switch; model/provider with no catalog price; incomplete usage; no cache marker, mixed TTLs, and lifetime mismatch; streaming input; enabled thinking, tool forcing, JSON format, and thread continuation; a real follow-up before the warm deadline; a warm that gets a cache hit, a miss, 429, 5xx, timeout, or overload; proxy sleep/restart; multiple simultaneous subagents; and a user returning after the prediction window. Verify byte-stable cache prefixes, no warm on unsupported cases, no interference with real requests, bounded retries, no prompt or credential in logs/storage, and visible warm costs without claimed savings.

### Sources

- [Caveman warm-cache overview and measurement status](https://github.com/JuliusBrussee/caveman/blob/main/README.md#smaller-rocks)
- [Warm policy, eligibility, scheduling, and accounting](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/gateway/cache_warm.go)
- [Return-time prior and its provenance](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/gateway/cache_warm_table.json)
- [Local return-gap learning and persisted counts](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/gateway/cache_warm_table.go)
- [Warm request and Cloud-link keepalive](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/cloudlink/warm.go)
- [Module and process kill switches](https://github.com/JuliusBrussee/caveman/blob/main/proxy/cmd/caveman-proxy/cache_warm.go)
- [Warm costs and exclusions in stats](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/stats-accounting.md)
- [Configuration and `CAVEMAN_CACHE_WARM`](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/configuration.md)
- [Stats warm-count display](https://github.com/JuliusBrussee/caveman/blob/main/packages/cli/src/stats-cli.ts)
- [Policy/simulator parity and safety tests](https://github.com/JuliusBrussee/caveman/blob/main/proxy/internal/gateway/cache_warm_policy_test.go)

## Pass 7: Middleware — provider-native compression with exact recovery

### Executive summary

Caveman middleware inserts a compression boundary into existing framework and provider clients without taking over inference. The application keeps its provider, tools, retry behavior, streams, and original conversation. An adapter selects eligible tool-result text, asks a separately running Caveman runtime for a smaller replacement, and patches a copy of the outbound request. The runtime stores the exact original and returns a recovery handle the model can use through `caveman_retrieve`.

This is not generic prompt compression, nor does the adapter guarantee that the model will recover omitted context. It only compresses entry points that can register a real recovery executor; other entry points stay unchanged and report why. That condition is the core design trade-off: reversibility is provided by an explicit tool loop, not by the replacement text itself.

### 1. Narrow transformation boundary

The adapters recognize native provider request shapes rather than converting every framework message into a common conversation format. The TypeScript implementation preserves the native fetch/client path, and the Python implementation similarly works with provider-native structures. Both select successful text tool results that match a preceding tool call. Errors, unmatched or ambiguous calls, retrieval results, multimodal or mixed-format content, and unsupported request shapes are protected or passed through.

The adapter hashes a bounded manifest of conversation items to establish context continuity; it does not send the full prompt history to the middleware runtime. It sends selected candidate result text, its identity, context digests, the scope, and request metadata. Image and byte-like content is represented by hashes. A remote runtime therefore receives potentially sensitive tool output and stores the original, even though it does not receive ordinary system or user prompt text as message content.

The host application's conversation remains unchanged. Only a copied outbound request gets the replacement. The replacement includes an explicit recovery marker and a scoped handle. Before applying a plan, the client validates every replacement, including the recovery capability, handle format, original digest, replacement digest, marker, and strict byte-size reduction. An invalid replacement rejects the whole plan rather than partially mutating the request.

Recovery is exact but model-mediated: the model must call the registered tool to obtain the original. Unknown, expired, or unavailable handles are returned as tool errors so the framework's normal tool loop can continue. Exact storage does not prove that the model will ask for recovery or produce an equally correct answer.

### 2. Framework compatibility and recovery ownership

The packages provide native adapters across AI SDK, OpenAI, Anthropic, LangChain, and other frameworks. They distinguish certified integrations, gated by conformance tests, from experimental integrations whose APIs may change in a minor release. A listed supported-version range is not evidence that every version in the range was tested; the READMEs separately publish exact tested versions and compatibility behavior.

Compression depends on the specific entry point being able to register and own the recovery executor. In the TypeScript README, for example, `withCaveman` compresses while `createCavemanMiddleware` only records; OpenAI and Anthropic wrappers likewise have compressing tool-runner paths and record-only calls. Missing recovery ownership, a conflicting `caveman_retrieve` tool, an unsupported framework version, or an ineligible request leaves input unchanged with a reason. OpenAI Responses turns that persist provider-side state also pass through by default unless explicitly opted in.

This creates an intentional compatibility hierarchy: keep host inference working first, compress only when the adapter can prove the needed tool contract, and make unsupported cases visible instead of silently approximating them. TypeScript adapters require Node.js because they use async-context ownership; Edge runtimes are not supported.

### 3. Runtime, scope, and data lifecycle

The adapter package and compression runtime are separate processes. The client can run in `off`, `record`, or `compress` mode; the client defaults to compression while the standalone runtime defaults to recording. Operators must set both deliberately. A local `caveman start` uses SQLite. A shared SQLite runtime must have exactly one replica and durable storage; two replicas must not share one SQLite file. PostgreSQL supports multiple replicas without session affinity, because any replica can retrieve a handle created by another. If the backing store cannot survive a restart, the runtime disables compression rather than risk losing an original.

Every request is scoped by principal, namespace, session, branch, and cache epoch. Handles, originals, and choices belong to that authority; another principal cannot retrieve a handle by guessing its scope. Originals expire with their scope (24 hours of inactivity and a seven-day hard cap by default), and the session-delete route revokes and removes them. Originals are encrypted at rest when an encryption key is configured; without one, protection depends on database or file permissions.

Remote use is a separate data boundary. Non-loopback endpoints require explicit remote-content permission, and non-loopback HTTP also requires an explicit insecure-transport opt-in. The runtime authenticates its own client credential; the adapter does not send a model-provider API key. Remote deployment still receives the selected tool text and retains originals, so teams must configure TLS, authentication, namespace authorization, persistence, and retention for the sensitivity of their tool data.

### 4. Failure behavior and evidence

The normal contract is fail-open: runtime outages, invalid plans, unsupported requests, and adapter errors leave the original provider request intact and produce a reason. Strict mode is available when an application prefers middleware errors over pass-through; readiness checks can surface integration problems before serving traffic. This keeps inference availability separate from optimization availability, while making it possible to enforce middleware in deployments that require it.

Decision reports contain statuses, reasons, transform IDs, counts, and call IDs, but no token counters. Local segment-size estimates are inferred; actual provider usage and billed savings are separate evidence. The reviewed middleware materials provide no quantified end-to-end benchmark establishing token savings, quality equivalence, or net cost reduction. A smaller request body is a mechanism-level result, not proof of a cheaper or equally successful session.

### 5. Lessons for our platform

1. **Keep the host's provider path intact.** Integrate at native client/framework seams so application-owned tools, retries, streaming, and provider selection remain authoritative.
2. **Make transformation eligibility explicit and narrow.** Identify the exact result structures that can be changed; protect errors, ambiguous shapes, multimodal content, and provider-managed state.
3. **Pair lossy output with a real recovery path.** Register and verify an executable recovery tool before replacing content. Treat a prompt schema or marker alone as insufficient proof of recovery.
4. **Preserve request immutability and validate before applying.** Patch a copy, bind replacements to original digests and scope, and reject the entire plan if any replacement violates the contract.
5. **Keep optimization optional to inference availability.** Pass through unchanged by default on optimization failures, report a stable reason, and offer strict readiness/error behavior for deployments that need enforcement.
6. **Design the runtime as a security and durability boundary.** Scope data to authenticated principals, use explicit remote-content consent, encrypt retained originals when appropriate, enforce retention/deletion, and disable transforms if recovery storage is ephemeral.
7. **Measure provider outcomes, not only local bytes.** Pair transformation counts with actual input/cache usage, provider cost, latency, recovery calls, task success, and quality checks. Do not infer savings or fidelity from shorter wire payloads.

**Suggested acceptance cases:** every certified adapter's tested floor and ceiling; unsupported and experimental versions; compressing and record-only entry points; missing, conflicting, or unregistered recovery tools; malformed plans, digest mismatch, and replacements that are not smaller; matched, duplicated, failed, and multimodal tool results; runtime outage, timeout, cancellation, and strict-mode behavior; unknown, expired, deleted, and cross-principal recovery handles; SQLite restart and PostgreSQL replica failover; remote HTTP/HTTPS policy, authentication, and namespace denial; and a provider-stored Responses turn. Verify unchanged original host history, no content in reports/logs, no compression without durable recovery, and separate reporting of provider-measured usage versus local estimates.

### Sources

- [TypeScript middleware README: integrations, runtime modes, budgets, and limits](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/typescript/README.md)
- [Python middleware README: adapters, compatibility tiers, and recovery behavior](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/python/README.md)
- [Middleware protocol: scope, validation, budgets, lifecycle, and transport](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/middleware-protocol.md)
- [Middleware deployment: stores, replicas, authentication, encryption, and retention](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/deploy.md)
- [TypeScript adapter transport and request projection](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/typescript/src/transport.ts)
- [Provider-native result selection](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/typescript/src/provider-leaves.ts)
- [Python fail-open guard and recovery handling](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/python/caveman_middleware/_guard.py)
- [Python native request views and bounded manifests](https://github.com/JuliusBrussee/caveman/blob/main/packages/middleware/python/caveman_middleware/_native.py)

## Pass 8: Cross-cutting review — architecture and adjacent surfaces

### Executive summary

The six feature analyses remain useful, but they do not cover the full Caveman platform. A repository-level pass surfaced three areas worth carrying into our design discussions:

1. **A local, composable runtime and a broad agent integration layer** are the foundation under the six features.
2. **The local tool/workflow ecosystem** includes browser, memory, MCP Code Mode, pixel transport, and agent delegation—not only Blocks and middleware.
3. **Caveman Code and Caveman Cloud** are now prominent adjacent products. The README gives useful product positioning, but the repository does not contain enough Cloud implementation detail to treat those claims as an architecture review.

No finding from this pass changes the feature-specific conclusions above. The main gap is that those passes can make Caveman look like seven independent optimizations; in reality, they are optional layers around a shared local runtime, installation system, recovery store, measurement model, and connected-service boundary.

### 1. Shared runtime and integration architecture

Caveman separates the local data path into small processes joined by loopback HTTP, stdio/MCP, and local files. The proxy adapts the provider request, applies enabled transforms, forwards it, and records usage. The Engine handles deterministic classification and byte transforms; it does not own networking, persistence, or token accounting. Recovery, memory, browser, and tool-catalog functions live in separate tools. A transform that cannot parse, store recovery data, produce a smaller result, or meet its safety gate falls back to original input.

This boundary is a useful platform pattern: keep transformation logic independent from transport, authorization, persistence, and provider billing. It also makes failure contracts explicit. A broken optimization should not masquerade as a successful provider response or prevent ordinary inference when pass-through is safe.

The adoption layers are independently usable: response skills change output style; hooks and plugins connect agent lifecycle and tools; the local proxy changes eligible model-bound context; SDKs and middleware integrate application code. Local functionality does not require an account. Connected commands and hosted services do, and a hosted gateway receives full request and response content while proxying. “Local” describes where Caveman processes the request, not whether the selected model provider receives it.

Agent support is also layered, not binary. The repository has declarative profiles for proxy-aware CLI wrapping, native hooks/plugins for some agents, and skill-only installation paths for others. A broad “works with” or skill-install count does not establish that every host supports proxy wrapping, Auto, recovery, or the same lifecycle hooks. For our platform, publish capability-by-host and feature-by-host matrices, including tested versions, auth paths, recovery availability, and fallback behavior.

### 2. Important surfaces outside the six feature passes

The repository describes several adjacent capabilities that could inform our agent platform, but have not been analyzed to the depth of the six requested areas:

- **Caveman Code:** the README now leads with a desktop product for running multiple coding agents in one window on existing subscriptions or keys. It reports Terminal-Bench 4 results of $1.21 versus $1.52 per solved task for GPT-6.1 Sol against Codex (90 of 192 paired runs solved both), and $5.19 versus $6.04 for Opus 5.5 against Claude Code (97/180 versus 83/177 solved). The README says these results use a measured harness build with three benchmark-only settings enabled; the shipped app disables those settings. Treat this as product-level evidence with a deployment mismatch, not proof that the shipped desktop app has the same measured behavior.
- **Caveman Cloud:** the README positions a separate service for agents teams build, with observability, task-specific evaluations, and an Autopilot that tests proposed changes and asks for pull-request approval. The CLI reference says this repository documents client behavior and public contracts, not hosted implementation details. This is a relevant product direction, but needs a separate review of the public Cloud contracts and a clear separation between documented claims and inspectable implementation.
- **MCP Code Mode and delegation:** the local Code Mode gateway offers tool discovery, read-only multi-step execution, a separate mutation surface, and exact recovery. Cavecrew likewise separates read-only investigation, constrained building, and review; the optional delegate tool is opt-in. The notable platform pattern is separating read from write authority and preserving the host’s approval prompts, while counting the extra model calls and context needed for delegation.
- **Browser and memory tools:** the browser bridge captures accessibility structure, filters it by a query, and returns actionable references with recovery; its actions and JavaScript evaluation can change external state. Cavemem stores durable local facts with ranked recall and supersession history. Both suggest useful primitives, but require explicit permissions, provenance, freshness, retention, and recovery policies.
- **Other model-bound transformations:** pixel mode sends a lossy image representation to supported vision models; `/caveman-compress` rewrites a memory file, keeps a backup, and sends that file to the configured model provider; the command-output shrinker preserves selected structure and recovery. These have different fidelity, privacy, and authorization risks from ordinary text trimming.
- **Operator tooling:** `status`, `doctor`, `setup --dry-run`, record mode, `trial`, and `stats` create an observe → explain → enable → measure loop. The feature passes describe some of these controls, but do not evaluate the setup/rollback and operator experience as one system.

These are candidates for follow-up, not implicit claims that the tools are safe or effective. In particular, browser actions, pixel transport, Code Mode execution, and memory recall should be reviewed against the platform’s permission and tenant model before borrowing their behavior.

### 3. Cross-cutting privacy and evidence model

Caveman’s privacy story has several distinct routes that should not be collapsed into “local” or “cloud”:

- The local proxy keeps its processing and recovery store on the machine, but sends the resulting model request to the selected provider. Its default loopback listener assumes one trusted local operator; shared exposure requires deliberate authentication and deployment controls.
- The CLI sends default usage telemetry with command and token counts, a random install ID, OS, and IP address, while its README says it does not send prompts, code, paths, or user scripts. `caveman telemetry off` and `DO_NOT_TRACK=1` disable it. This is separate from Auto’s routing excerpts, which go to Cloud when a signed-in user selects Auto.
- Hosted gateway traffic, Auto decision excerpts, the hosted middleware runtime, and locally stored recovery content are separate data flows with different payloads, retention, credentials, and controls.

The product model also names an evidence vocabulary: `inferred` for local tokenizer or price estimates, provider-reported usage, `benchmark_counterfactual` for paired benchmark results, and `verified` for a connected evidence state that local tools cannot mint. That vocabulary supports the repeated cautions in the feature passes. Our platform should carry evidence basis and provenance with a metric, not promote a local estimate to verified savings through a report or UI label.

### 4. Recommended follow-up priorities

1. **Review the integration and trust model end to end.** Map profiles, hooks/plugins, setup, removal, update/version checks, local proxy, recovery MCP, and the behavior when organization policy overrides injected settings.
2. **Review Code Mode and browser permissions.** Confirm tool discovery cannot grant authority, read-only execution is actually enforced, mutations stay under host approval, and browser actions have operation-level permission and audit controls.
3. **Review Caveman Code and Cloud separately.** For the desktop app, distinguish benchmark harness from shipped defaults. For Cloud, inspect public contracts and data-flow/retention docs; do not infer hosted architecture from README claims.
4. **Consider memory and operator loops as platform capabilities.** Any durable memory needs source, freshness, supersession, and tenant boundaries. Any optimizer should support dry-run, rollback, actual provider usage, and evidence-basis labels.
5. **Maintain a compatibility/evidence register.** Track host × integration × capability × version, and track each benchmark’s revision, method, baseline, sample size, uncertainty, and whether it measures a fixture, provider request, or complete task.

### Sources

- [Caveman architecture and local process boundaries](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/architecture.md)
- [Caveman product model and local/connected boundary](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/product-model.md)
- [Agent wrapping and supported integration patterns](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/agent-wrapping.md)
- [Skills, hooks, plugins, and installation lifecycle](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/skills-hooks-and-plugins.md)
- [Local tools: MCP, Code Mode, memory, browser, and shrinker](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/local-tools.md)
- [Exploration, Cavecrew, and delegation boundaries](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/exploration-and-delegation.md)
- [Security, trust model, data flow, and privacy](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/security-and-privacy.md)
- [Evidence labels and local savings accounting](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/stats-accounting.md)
- [Testing and benchmark requirements](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/testing-and-benchmarks.md)
- [Caveman README: current product, benchmark, and privacy overview](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/README.md)

## Pass 9: Deep dive — TOON, memory, pixel, compression, and evaluation

### Executive summary

These features are not one interchangeable “compression” layer. TOON changes a structured value’s representation; pixel changes text into an image; Cavemem retrieves durable facts; output and tool-catalog shrinkers produce bounded, recoverable views; `/caveman-compress` rewrites a persistent file; and `trial`/evals measure different things. Each needs its own fidelity, permission, recovery, retention, and evidence contract.

The strongest platform lesson is to preserve exact source before any lossy model-facing transform, and to evaluate the agent’s task—not just the transformed bytes or local token estimate. Caveman has several useful pieces of that pattern, but its single-user local memory and MCP tools do not meet our launch governance or integration contract.

### 1. TOON and Cavemem

**TOON is an explicit encoding choice, not general auto-detection.** It is intended for structured context such as uniform arrays with repeated keys, and is used only when the encoded form is smaller. Its parser rejects duplicate JSON keys and malformed TOON; round-trip and fuzz tests check JSON-value equivalence for supported inputs. That is structural value preservation, not byte identity: whitespace and representation can change. Caveman marks TOON S4 and excludes tool-call arguments, correctly treating model-visible re-encoding as behaviorally significant. Platform use should likewise be limited to data context, retain the original where exact representation matters, and never rewrite executable arguments.

**Cavemem stores raw text first and compresses only at recall.** It uses local SQLite and deterministic BM25 with a 0.1 default relevance threshold and a no-match result, up to five hits, a default 2,000 inferred-token budget, and a 256 KiB per-memory cap. It supports remember, recall, supersede, history, and forget; recall-time compression can return a CCR handle to the exact source. Supersession preserves history. `forget` removes one memory ID and repairs adjacent lineage, so forgetting a current version does not itself erase its historical versions. The implementation has no tenant/principal scope, provenance or poisoning gate, nor a retention policy comparable to our requirements.

Our [release scope](../requirements/RELEASE-SCOPE.md#35-subsystem-05---context-memory--knowledge-retrieval) makes Mem0 a core launch dependency, alongside session/checkpoint state and stateless RAG. It requires tenant/principal isolation, poisoning write-gates, CRUD/right-to-forget, retention, and pre-persistence redaction. Cavemem is useful precedent for bounded retrieval, explicit supersession, and reversible recall—not a replacement for Mem0 or those controls. Its MCP interface is also not a launch integration path: [SD-09](../requirements/RELEASE-SCOPE.md#resolved--sd-09-mcp-support-at-launch-both-directions) excludes MCP in both directions; platform tools must use the native capability registry and Temporal Activities.

### 2. Pixel and compression tools

**Pixel is opt-in and model-gated.** In explicit pixel mode, eligible text is rendered as PNG for an allowlisted vision model; the default allowlist is `claude-fable-5` and `gpt-5.6`, and operators can disable conversion. Caveman stores the original through CCR before emitting images, and leaves original text in place if recovery storage fails. But OCR, density, layout, and model-specific image pricing create different fidelity and cost risks from text compression. A locally smaller request is not proof of lower provider cost or equivalent task performance. Any platform experiment should gate model and data class, preserve the original, record image-token usage, and test actual task outcomes.

**The compression tools have different risk profiles.**

- `caveman tools shrink` structurally reduces command/tool output, while keeping the full source in CCR. It has a 32 MiB structural-input cap and a separate 8 MiB default command-capture bound; oversize input is rejected or handled explicitly. The tool-catalog shrinker preserves schema fields and recovery, but shortens descriptions, which can still change tool selection.
- `/caveman-compress` sends a natural-language file’s text to the configured model provider and overwrites that file. It refuses likely secret paths and credential-shaped content, caps files at 500 KB, masks code, preserves YAML frontmatter, creates and verifies a byte-exact out-of-tree backup, then stages and validates the rewrite. Validation covers structure such as headings, code, URLs, paths, inline code, and invented numbers; it does not prove semantic equivalence, and some mismatches are warnings. This is safer than an unbacked rewrite, but it is still a persistent mutation, relies on heuristic secret detection, and has no semantic or human-approval guarantee of its own.

### 3. `trial` and evals

`caveman trial` launches an agent against its own local recording proxy. Raw request payloads are stored in the local SQLite database only for explicit trial labels; reports omit payloads, and the database is mode 0600. Replay has a default 256 MiB aggregate payload cap. I found no trial-payload-specific purge or TTL path in the current implementation, so retention and deletion need an explicit policy. A preflight refusal when native routing pins the agent elsewhere is a useful safeguard against a successful-looking empty measurement.

Trial replay is narrow: it applies the local Engine to eligible OpenAI/Anthropic request segments captured in one run. Its report labels the delta as inferred `o200k_base` tokens, gives it zero dollar savings, marks it `needs_eval`, and says the task outcome was not evaluated. This is a useful local opportunity finder, not a paired counterfactual, provider invoice, or task-quality evaluation.

There are two stronger-but-distinct eval patterns. The response-skill eval compares baseline, terse-control, and skill arms; its fidelity scorer uses fixed regex checks, and its README says no fidelity snapshot is committed. Separately, `engine/evals` replays committed fixtures through transformations using fail-closed graders for ratios, structure, required keys, and recovery probes. Its optional quality layer sends the same fixture question with baseline and transformed context to a model runner and grades both answers; deterministic echo/answer-key runners are useful harness checks but are not model evidence. Neither is a full agent/tool trajectory replay.

Our [evaluation scope](../requirements/RELEASE-SCOPE.md#37-subsystem-07---testing--quality-gates) requires deterministic fixtures, byte-identical replay, fault injection, and offline CI evaluation with trajectory replay and golden datasets; online production evals remain unresolved under SD-20. Caveman’s fixture gates and explicit evidence labels are good building blocks. The platform should connect them to complete trajectories and task outcomes, keep provider-reported usage separate from local estimates, and report baseline failures, recovery, exclusions, and regressions.

### 4. Platform takeaways

1. Keep representation changes scoped: structured context, executable arguments, images, tool schemas, command output, memory, and persistent instructions need separate policies.
2. Make exact recovery, authorization, retention, and deletion part of the transform contract—not optional follow-up behavior. For memory, erasure must cover relevant versions and derived/recovery data, not only the current ID.
3. Use Caveman’s fail-closed size limits, original-before-transform ordering, and explicit `needs_eval` status as patterns. Add tenant/principal scope, provenance, redaction, and durable audit before applying them in shared workflows.
4. Evaluate complete tasks against a baseline and transformed treatment. A round-trip property, structural grader, inferred token delta, or successful recovery call alone does not establish answer quality or cost savings.
5. Translate useful MCP-only tools into native platform capabilities; do not adopt Caveman’s local MCP surface contrary to the launch scope.

### Sources

- [TOON and pixel context rules](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/toon-and-pixel.md)
- [TOON encoder](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/engine/compressors/toon_encode.go) and [round-trip tests](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/engine/compressors/toon_roundtrip_test.go)
- [Cavemem interface and limits](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/mem/README.md)
- [Cavemem recall, supersession, and forget implementation](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/mem/store.go)
- [Output and tool-catalog shrinkers](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/docs/technical/local-tools.md)
- [Memory-file compressor](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/caveman-compress/scripts/compress.py) and [structural validator](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/skills/caveman-compress/scripts/validate.py)
- [Trial capture and local replay](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/proxy/internal/store/trial_store.go)
- [Trial payload storage schema](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/proxy/internal/store/store.go)
- [Response-skill eval design and limitations](https://github.com/JuliusBrussee/caveman/blob/41d4d9afb04a62a4ced3285326998b44895493b1/evals/README.md)
- [Fixture and model-quality eval harness](https://github.com/JuliusBrussee/caveman/tree/41d4d9afb04a62a4ced3285326998b44895493b1/engine/evals)
- [Platform memory and evaluation launch requirements](../requirements/RELEASE-SCOPE.md)
