# Builder Primitives

## Unresolved Scope Decision SD-15

| ID | Decision | Affects | Blocking? |
| :--- | :--- | :--- | :--- |
| SD-15 | **Advanced builder primitives:** `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight migrations. | 01, 02, 06 | No |

## 3.1.UR-01 `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight state migrations (SD-15).

> ***SD-15 Advanced builder primitives:** `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight migrations.*
>
> This groups three separate scope decisions, not one technical blocker. The docs sketch how each might work, but haven't settled whether each is worth building for the first release. They could be decided separately:
>
> 1. **`.addHypothesisFork`** - explore alternatives in parallel. A workflow could try multiple strategies from the same starting state, then combine their results. The challenge is keeping branches isolated and execution replay-safe, and defining a reliable way to merge branch results. The latter is also connected to the separate open question about type guarantees at branch joins (**BD-03**, "***Fluent API type inference.** What `.addStep()` carries forward, and what `.addChoice()` / `.addParallelForEach()` guarantee at branch joins.*"). See the [authoring proposal](docs/discovery/01-workflow-authoring-sdk.md#L366) and [execution details](docs/discovery/02-durable-execution-engine.md#L828).
>
> 2. **`.addStreamingStep`** - show generated output as it arrives. Instead of waiting for a long response to finish, the UI receives token-sized updates. Those updates should travel over a separate stream rather than filling Temporal's durable history; only the completed result is saved as workflow state. That requires decisions about stream delivery and what happens if a run is interrupted. See the [authoring proposal](docs/discovery/01-workflow-authoring-sdk.md#271) and [execution details](docs/discovery/02-durable-execution-engine.md#L794).
>
> **BD-03 is resolved in Subsystem 01 discovery (no new ADR/RFC):** structured path-aware type inference — dual state type parameters `WorkflowBuilder<TDeclaredState, TCurrentState, TInput, THelpers>`, `.addStep()` field-overwrite merge (`Omit<TCurrentState, keyof TDelta> & TDelta`, optional properties never treated as guaranteed), scoped branch builders returning exit types with downstream state as the **discriminated union** of branch exits (never an intersection), `.addParallelForEach` fan-in reducers over `readonly TBranchOutput[]` (or keyed objects preserving failure unions under `collect-errors`), conservative fallback to `TDeclaredState`/explicit validated entry schemas for arbitrary jumps/skipped/recovered steps/conditional loops, and a compile-pass / compile-fail (`@ts-expect-error`) proof standard. Normative spec: `01 §Structured Path-Aware Type Inference (BD-03 / 3.1.UR-04 — resolved)`. Closes `3.1.UR-04`.
>
> There are two separate decisions with `.addStreamingStep`: **how token deltas reach the UI** and **what happens to generation when a connection or execution is interrupted**. The design already says deltas stay out of Temporal history and only the completed result is committed to workflow state ([SDK proposal](docs/discovery/01-workflow-authoring-sdk.md#L271), [engine proposal](docs/discovery/02-durable-execution-engine.md#L794)). The exact delivery and recovery policies remain open.
>
> **Stream delivery options**
>
> | Option                                                       | Pros                                                         | Cons                                                         |
> | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
> | **Live-only relay** (e.g., Pub/Sub to SSE)                   | Low latency; little storage; simple.                         | A disconnected client misses deltas; broker interruptions can leave gaps. The UI can fetch the final result later, but can’t replay the live stream. |
> | **Replayable event log + SSE** (e.g., Redis Streams or a run event store with sequence cursors) | A reconnecting UI can resume from its last cursor; supports gap detection and recovery. The discovery notes already propose monotonic cursors for a gapless replay-to-live transition ([event cursor proposal](docs/discovery/02-durable-execution-engine.md#L50)). | More storage, retention and cleanup work; requires careful ordering, deduplication, access control, and redaction. Delivery is not magically “exactly once”—clients still need to handle repeated events. |
> | **Hybrid**: durable, short-lived event log; SSE as the live transport | Responsive live display plus reconnect/replay; retention can be limited to reduce storage and exposure. | More moving parts than live-only delivery. Requires deciding which events to retain and for how long. |
>
> The discovery notes mention both Pub/Sub/SSE and Redis Streams, which have different recovery properties. They also call for tenant/run-scoped streams and redaction before events reach a socket or broker (`stream isolation and redaction`).
>
> **Interruption options**
>
> - **Viewer disconnect:** Keep generation running and let the UI reconnect/replay, or cancel generation when the connection drops. Continuing avoids losing useful work but spends time and model budget while nobody is watching; canceling saves resources but makes a transient network drop disruptive. I’d treat disconnect as *not* a cancellation and require an explicit stop/cancel action.
> - **Worker or model failure:** Retry the generation Activity, or fail the step and require an explicit retry. Retrying is more resilient, but may repeat model cost and produce different text. Give each attempt its own ID and sequence so the UI can distinguish a retry from continuation; don’t present chunks from a failed attempt as the successful result.
> - **Cancel or timeout mid-generation:** Keep partial text as an explicitly incomplete draft, or discard it. Keeping it can help the user understand what happened, but it must not be mistaken for committed workflow output. Discarding is simpler and safer, but loses potentially useful text. In either case, only a successful Activity should commit the final output to workflow state.
>
> A reasonable starting design would be the **hybrid** delivery option: sequence-numbered, redacted deltas in a replayable event log with bounded retention, delivered live over SSE. Treat deltas as provisional; commit only the completed result. On retry, start a distinct attempt; on cancellation or failure, emit a terminal status that tells the UI whether any partial output is retained. This fits the existing proposals, but those policies still need a decision.
>
> The existing proposal already gives **`.addStreamingStep()`** an `options` parameter and describes out-of-band deltas plus a final state commit ([streaming step proposal](docs/discovery/01-workflow-authoring-sdk.md#L271)).
>
> An illustrative policy could be:
>
> ```typescript
> .addStreamingStep('draft', handler, {
>   stream: {
>     delivery: 'replayable',       // default; or 'live-only'
>     partialOnFailure: 'discard',  // default; or expose as incomplete
>   },
> });
> ```
>
> **I’d recommend:**
>
> - **Default to replayable/hybrid delivery:** use SSE for live updates and a bounded, cursorable event log for reconnects. Let authors request live-only delivery when replay isn’t useful, but don’t expose Redis, cursor, or retention implementation details.
> - **Default to discarding failed partial output:** optionally let authors expose it as explicitly incomplete, subject to security policy. It must not be confused with the successful result committed to workflow state.
> - **Don’t treat a dropped UI connection as cancellation.** A disconnect can be transient; keep the run going by default. Stop it through an explicit cancel action. If we later support cancel-on-disconnect, make it opt-in and clear that it can cancel useful work after a network hiccup.
> - **Keep retention limits, redaction, and whether persistence is allowed under operator policy.** Authors can declare a preference, but shouldn’t be able to override tenant or data-sensitivity controls.
>
> That gives workflow authors meaningful control over user-visible behavior while keeping delivery reliable and governance consistent. The hybrid default aligns with the existing proposals for out-of-band stream events and gapless replay-to-live cursors ([activity relay](docs/discovery/02-durable-execution-engine.md#L794), [event cursor](docs/discovery/02-durable-execution-engine.md#L50)).
>
> 3. **`.configureVersion`** - update state for workflows that outlive a deployment. A workflow may pause for days awaiting approval, while the platform is upgraded and its state schema changes. This feature would migrate the saved state into the new shape and preserve Temporal's replay behavior. The decision is whether to provide this migration mechanism at launch, or handle active workflows through another versioning or deployment policy. See the [authoring proposal](docs/discovery/01-workflow-authoring-sdk.md#L656) and [execution details](docs/discovery/02-durable-execution-engine.md#L895).
>
> So the decision to resolve in [SD-15](docs/requirements/RELEASE-SCOPE.md#L374) is essentially: which of these capabilities are needed for launch, and which can wait?

## **`.addHypothesisFork(name, config)`**

The `.addHypothesisFork()` method implements **multi-hypothesis evaluation (simulation branching)** inside your agentic workflow. It is the premier operational primitive for advanced AI decision-making—such as allowing an LLM to evaluate three competing infrastructure remediation patches simultaneously, calculating cost vs. performance trade-offs across distinct strategies, or implementing self-correction paths via a **Tree of Thoughts** design pattern.

Instead of running steps sequentially or building complex manual branching paths, you define a fixed set of named `branches` along with a functional `merge` gate. The engine duplicates the exact state frame in memory, executes the distinct pipeline tracks concurrently as completely isolated sub-threads, and yields them all up to a singular, type-safe reduction function to select or merge the optimal path back into primary memory.

#### 📋 Method Signature

```typescript
  /**
   * Generates isolated multi-hypothesis simulation tracks executing
   * concurrently from a common state root.
   * 
   * Orchestrates complex Tree-of-Thoughts pipelines by isolating independent
   * state trajectories  before converging the parallel outcomes into a type-safe
   * consensus or path selection reducer.
   * 
   * @param name The descriptive identifier for the hypothesis fork node.
   * @param config Schema managing the named sub-graph branches and the final convergence merge logic.
   */
  addHypothesisFork(
    name: string,
    config: {
      branches: Record<
        string,
        (subBuilder: WorkflowBuilder<TState, TInput, THelpers>) => void>;
      merge: (
        branchResults: Record<string, TState>,
        currentState: Readonly<TState>
      ) => Partial<TState>;
    }
  ): this;
```

#### ⚙️ Behavior & State Resolution Rules

- **State Level Isolation Envelopes:** When a branch kicks off, it receives a completely isolated, decoupled clone of the master state at that exact microsecond. Mutations or state updates executed inside `strategyA` are completely invisible to `strategyB`, ensuring zero cross-talk or race conditions during the simulation phase.

- **The Typed Reduction Merge Gate:** Once all branches conclude their processing paths, the `merge` callback fires. The first argument (`branchResults`) is a strongly-typed dictionary containing the **complete final state** of every branch, mapped by their keys (e.g., `branchResults.strategyA`).

- **Deterministic Evaluation:** The developer writes a pure evaluation function comparing branch outcomes. This function must return a `Partial<TState>` delta, which the core engine uses to update the primary master workflow timeline, cleanly concluding the simulation fork.

#### 💻 Code Examples

##### 1. Evaluating Competing Infrastructure Mitigation Strategies

An enterprise agent that forks to evaluate two different ways to handle a resource shortage (scaling out replicas vs. upgrading the instance size), calculates their cost impacts, and automatically chooses the most cost-effective path.

```typescript
.addHypothesisFork('evaluateMitigationStrategies', {
  // 1. Declare the isolated simulation tracks
  branches: {
    scaleUpReplicas: (branch) => branch
      .addStep('simScaleUp', async (state, ctx) => {
        // Hypothesize adding more running pods
        const costWeight = 15.00 * 4; // Est. $60 dollar compute increase
        return { 
          proposedAction: 'SCALE_REPLICAS', 
          estimatedCostIncrease: costWeight,
          confidenceScore: 95 
        };
      }),
    upgradeInstanceSize: (branch) => branch
      .addStep('simInstanceUpgrade', async (state, ctx) => {
        // Hypothesize moving to beefier cloud hardware instances
        return { 
          proposedAction: 'UPGRADE_HARDWARE', 
          estimatedCostIncrease: 120.00,
          confidenceScore: 98 
        };
      }),
  },

  // 2. The Type-Safe Merge Gate: Select the optimal state modification
  merge: (results, currentState) => {
    // Easily compare the final results computed by each branch track
    const strategyA = results.scaleUpReplicas;
    const strategyB = results.upgradeInstanceSize;

    // Select the branch that fixes the issue with the lowest financial impact
    const optimalStrategy = strategyA.estimatedCostIncrease < strategyB.estimatedCostIncrease 
      ? strategyA 
      : strategyB;

    // Return the selected fields to collapse back into the master workflow memory
    return {
      selectedPlan: {
        action: optimalStrategy.proposedAction,
        cost: optimalStrategy.estimatedCostIncrease
      }
    };
  }
})
```

#### 💡 Design Rules for Plugin Developers

- **Side-Effect Restrictions inside Branches:** Because branches run concurrently inside isolated Temporal contexts, they should primarily focus on analytical, generative, or read-only tasks (such as running code tests in a sandbox or evaluating metrics via an LLM). Avoid executing irreversible external side effects (like merging a production Pull Request) inside the branch steps, as *both* branches will fire their actions before the merge gate can select a winner.
- **Comparative Simulation UI Layout:** When this primitive is encountered, the Backstage Frontend UI layout graph engine splits the visual pipeline timeline view into side-by-side **Comparative Simulation Lanes**. The user can see each agent branch running its calculations in real time. Once the merge gate runs, the chosen branch glows green while the discarded hypothesis track fades out, displaying an explicit checkmark badge showing the system's exact reasoning choice.

## **`.addStreamingStep(name, handler, options?)`**

The `.addStreamingStep()` method is a specialized variant of `.addStep()` designed explicitly for integrating **generative AI text streams (Vercel AI SDK)**.

When your agent needs to generate long-form text like markdown architecture summaries, pull request descriptions, or step-by-step triage logs, a standard step forces the developer to wait for the entire generation to complete before displaying anything to the user. The `.addStreamingStep()` method solves this by automatically intercepting the underlying async chunk stream and pumping token deltas directly down the **Server-Sent Events (SSE)** or WebSocket transport layer straight to the interactive Backstage frontend plugin card in real time.

#### 📋 Method Signature

```typescript
  /**
   * Appends an event-driven streaming step to the topology.
   * 
   * Used for real-time multi-agent delegation or tokens streaming 
   * through sandboxed proxy contexts before flushing changes to storage.
   * 
   * @param name The unique identifier for routing engine state hooks.
   * @param handler A handler mapping streaming events to partial state updates.
   * @param options Topology-specific lifecycle configurations.
   */
  addStreamingStep(
    name: string,
    handler: (
      state: Readonly<TState>,
      ctx: AgentContext<TInput, THelpers>
    ) => Promise<Partial<TState> | void> | Partial<TState> | void,
    options?: StepOptions<TState>
  ): this;
```

#### ⚙️ Behavior & Transport Mechanics

Behind the scenes, `.addStreamingStep()` switches the core execution engine's communication protocol:

- **Automatic Token Interception:** The framework intercepts the `ctx.ai.streamText` or `ctx.ai.streamObject` runtime loops. Every incoming text delta is automatically wrapped inside a standard `agent:stream_chunk` network event envelope.
- **The State Reduction Boundary:** The handler function still observes strict **state monad** principles. The raw token deltas bypass the main workflow `stateSchema` while streaming to keep the network overhead clean. Once LLM generation cleanly terminates, returning an optional delta dictionary consolidates any permanent metrics (like compilation results, final summaries, or token burn costs) back into your macro memory frame.
- **Declarative Infrastructure Protections:** It shares the exact same optional parameter object as `.addStep()` including explicit execution `timeout` metrics, `authorize` permissions checkpoints, and Saga `onRollback` recovery stack hooks.

#### 💻 Code Examples

##### 1. Live LLM Generation with Front-End Streaming

An agent step utilizing the Vercel AI SDK wrapper to stream an incident executive summary back to the user's dashboard view, while logging progress metrics.

```typescript
.addStreamingStep('generateExecutiveSummary', async (state, ctx) => {
  ctx.logger.info('Initiating generative triage summary block via Vercel AI SDK');

  // Trigger the streaming interface wrapper. The framework handles routing 
  // the text chunks natively down the active Backstage network stream.
  await ctx.ai.streamText({
    prompt: `Analyze the following cluster metric data and compile a dense senior-engineer overview:
             Metrics Profile: ${JSON.stringify(state.clusterMetrics)}
             Recent Commits: ${JSON.stringify(state.recentCommits)}`,
    onChunk: (chunk) => {
      // Optional interceptor callback hook if the developer needs to monitor, 
      // log, or selectively redact logs locally during processing.
      ctx.logger.debug(`Token chunk dispatched: ${chunk.length} bytes`);
    }
  });

  // Once the stream finishes completely, return an index status flag 
  // to permanently commit this state progress inside the workflow memory.
  return { 
    summaryGenerationStatus: 'COMPLETED',
    lastSummarizedTimestamp: new Date().toISOString()
  };
})
```

##### 2. Advanced Multi-Step Security Redaction & Streaming

A high-security streaming pipeline that combines declarative execution timeouts, native Backstage permission validation, and an internal data masking fallback step.

```typescript
import { catalogEntityModifyPermission } from '@backstage/plugin-permission-common';

.addStreamingStep(
  'generateRemediationPatch',
  async (state, ctx) => {
    ctx.logger.info(
        `Generating secure hotfix path template for ${ctx.input.serviceRef}`
    );

    await ctx.ai.streamText({
      prompt: `Generate an automated YAML mitigation patch script to solve: ${JSON.stringify(state.auditFindings)}`,
    });

    return { patchGenerated: true };
  },
  {
    // 1. Terminate stream if generation hangs or model experiences extreme latency
    timeout: '2-minutes',

    // 2. Strict Backstage catalog modify clearance verification check
    authorize: {
      permission: catalogEntityModifyPermission,
      getAttributes: (ctx) => ({ entityRef: ctx.input.serviceRef }),
    },

    onUnauthorized: 'abort', // Force-kill execution if user lacks proper clearance

    // 3. Compensation Cleanup 
    onRollback: async (state, ctx) => {
      ctx.logger.warn('Rolling back generated patch cache arrays.');
      // Execute cleanup capabilities...
    }
  }
)
```

#### 💡 Design Rules for Streaming Steps

- **Handling the Frontend Component:** When a workflow crosses a step registered via `.addStreamingStep()`, the Backstage Frontend UI framework dynamically shifts the active step panel from a generic loading spinner into a **Live Markdown Typing Card**. It consumes the real-time event pipeline to render text dynamically using modern layout typography.
- **Token Spend Controls:** If your workflow is configured with `.configureThrottling()`, the token counters measure expenditure *in real time as the chunks stream out*. If the LLM goes into a loop or suddenly breaches your maximum allocated Token-Per-Minute quota boundary mid-stream, the core engine will forcefully sever the connection, trigger a `QuotaExhaustionException`, and route execution to your error recovery handlers.

## **`.configureVersion(config)`**

The `.configureVersion()` method provides built-in schema evolution and **mid-flight state migrations** for your workflows. In enterprise environments, long-running agentic loops (such as multi-stage infrastructure moves, change management processes, or compliance audits) can remain active in the cloud for days, weeks, or even months.

If you deploy a backend code update that adds a step, deletes a choice, or changes your top-level Zod `stateSchema` while a workflow is actively sleeping, standard orchestration systems will break. **Temporal** requires strict execution determinism; any modification to the execution path of a running history will throw a fatal `NondeterminismError` and instantly corrupt the execution state.

`.configureVersion()` solves this problem. It allows you to increment your active version number and declare linear data migration functions. The framework uses this registry to intercept older, awakened workflows and transform their underlying state schema smoothly on the fly to match the latest deployed code version.

#### 📋 Method Signature

```typescript
  /**
   * Registers schema evolution rules and mid-flight state migration functions for
   * the workflow.
   * 
   * Prevents Temporal NondeterminismErrors during backend updates by intercepting
   * active,  historical execution streams and safely migrating legacy state frames
   * to match the latest deployed code.
   * 
   * @param config Configuration payload detailing version numbers and linear state transformation rules.
   */
  configureVersion(
    config: WorkflowVersionConfig
  ): this;
```

#### ⚙️ Behavior & Evolution Mechanics

- **Implicit Execution Versioning:** Under the hood, the core engine injects Temporal version markers (`Workflow.getVersion`) around every step registration boundary. The engine automatically inspects the execution token's version marker to determine which historical structural track it belongs to.
- **State Migration Pipelines:** If a workflow started under version 1 but awakens under a version 3 backend deployment, the engine interceptor grabs the stored state data and pipes it sequentially through your declared `migrations` functions (`v1-to-v2`, `v2-to-v3`) before invoking the next step handler.
- **Zod Compliance Re-Validation:** Once the historical state passes through the transformation pipeline, the core engine runs a final `safeParse` against the *current* Zod `stateSchema` to guarantee the migrated properties match your updated compilation interfaces perfectly.

#### 💻 Code Examples

##### 1. Managing Active Version Migrations

Evolving a cloud migration workflow by adding explicit compliance logging masks and transitioning legacy classification markers dynamically without disrupting running agent instances.

```typescript
const CurrentStateSchema = z.object({
  targetCluster: z.string(),
  // A property added in v3 that did not exist in older workflow versions
  complianceMasks: z.array(z.string()).default([]),
  tenantClassification: z.enum(['STANDARD', 'ENTERPRISE', 'LEGACY']),
});

export const cloudMigrationWorkflow = createAgentWorkflow({
  id: 'cloud-migration-workflow',
  stateSchema: CurrentStateSchema,
  inputSchema: MigrationInputSchema,
})
  // 1. Configure the schema evolution parameters at the root level
  .configureVersion({
    // The current active structural version matching the Zod schema above
    currentVersion: 3,

    // Ordered delta transformers to upgrade older state records on the fly
    migrations: {
      'v1-to-v2': (oldState) => {
        // Upgrades v1 states by adding the new default enum parameter
        return {
          ...oldState,
          tenantClassification: oldState.isEnterprise ? 'ENTERPRISE' : 'STANDARD',
        };
      },
      'v2-to-v3': (oldState) => {
        // Upgrades v2 states by mapping the newly added compliance array parameter
        return {
          ...oldState,
          complianceMasks: ['HIPAA_PHI', 'US_SSN'],
        };
      },
    },
  })

  // 2. Main execution pipeline continues normally
  .addStep('executeClusterScaffolding', async (state, ctx) => {
    // Even if this workflow was started six months ago on v1, entering this step 
    // now guarantees that 'state.complianceMasks' exists and is perfectly typed!
    ctx.logger.info(`Running scaffolding checks using compliance masks: ${state.complianceMasks.join(', ')}`);

    return await ctx.capabilities.backstage.scaffolder.runProvisioning({
      targets: state.targetCluster,
    });
  });
```

#### 💡 Design Rules for Platform Teams

- **The In-Flight Upgrade UI Alert:** When an older, sleeping execution wakes up and undergoes a state transformation, the engine streams an `agent:workflow_migrated` diagnostic token. The Backstage Frontend UI framework detects this intercept and automatically populates a system banner on the dashboard: `"Workflow state upgraded from v1 to v3 dynamically by engine."` This provides operations teams and system auditors complete clarity on why the historical data snapshot shifted versions.
- **Immutable Historical Snapshots:** Running a state migration function changes only the *active runtime memory context* in the current step processing frame. It does *not* retroactively rewrite the raw database history logs generated by prior steps months ago. This keeps your immutable regulatory audit trail perfectly intact, proving exactly what the agent did under the old code structure while allowing it to scale into the new code requirements seamlessly.
