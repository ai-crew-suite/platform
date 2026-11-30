# Intermediate Representation

The discovery notes describe the IR as JSON-serializable, so it can be represented as JSON-like data and stored or passed between components ([workflow SDK design](docs/discovery/01-workflow-authoring-sdk.md#L1144)). It is **not executable code by itself**. A generic interpreter traverses the graph and dispatches the work. The actual TypeScript handler functions live in a runtime registry; they aren’t serialized into the IR. The engine notes describe that split, including running step handlers as Temporal Activities ([execution engine design](docs/discovery/02-durable-execution-engine.md#L708)).

`.compile()` produces a serializable blueprint, but it does not turn arbitrary TypeScript functions into serializable code. The design notes actually describe `.compile()` as producing two things:

```bash
serializable Graph IR + in-memory registry of handler functions
```

The IR describes the graph; the registry holds the actual TypeScript callbacks. The worker must have the matching plugin / workflow code available so it can resolve those handlers. The notes propose that the Backstage module and standalone Temporal worker import the same workflow library (compiled blueprint and registry, shared workflow libraries). Temporal then interprets the graph and dispatches step handlers as `Activities` (Temporal bridge).

So authors can write code in their workflow package, but the code itself isn’t sent inside the IR. For a code node to run, its implementation must be deployed and registered in the worker. Side-effecting work belongs in Activities; replayed workflow logic must remain deterministic. If we wanted to accept arbitrary code submitted at runtime, that would require a separate mechanism, such as a constrained DSL or a separately designed sandbox—it isn’t provided by serializing the IR.

**“Portable IR”** means a portable workflow description, not a self-contained executable. The design should make clear how the worker resolves each IR node to the correct version-matched handler code.

**The IR would include each step’s serializable configuration**, such as its node ID, type, routing, options, and any static parameters. At runtime, the interpreter combines that with the run’s input and current state when invoking the step. The exact IR schema and parameter conventions are still design details, but the notes distinguish the serialized blueprint from the in-memory handler registry ([workflow blueprint](docs/discovery/01-workflow-authoring-sdk.md#L1149)).

For example, conceptually:

```typescript
{
  "id": "summarize",
  "type": "step",
  "handlerId": "summarizeRepository",
  "config": { "modelRef": "reasoning", "maxTokens": 1200 },
  "next": "review"
}
```

The handler function for `summarizeRepository` is **not** in that JSON. It’s executable code that must already be available to the worker.

So the two approaches differ mainly in **where the workflow structure lives and how it’s dispatched**:

1. **Workflow-specific code:** The worker has the workflow’s code as part of its deployment and executes it. The code defines both the flow and its handlers; it isn’t normally sent as a file for each run.
2. **Generic interpreter + IR:** The worker deployment has a generic interpreter and registered handlers. The run supplies or resolves a serialized graph, and the interpreter follows its topology and calls the matching handlers with that node’s config, input, and state. The notes describe resolving and pinning the blueprint when execution starts ([Temporal bridge](docs/discovery/02-durable-execution-engine.md#L722)).

Your Backstage-memory-space intuition is relevant to **how the worker finds the handlers**, but it’s not the fundamental distinction. An embedded Temporal worker can access a registry in the same process. A separate worker process cannot access Backstage’s in-memory objects; it must load the workflow package and register the same handlers itself. The docs propose shared workflow libraries for both deployments ([worker deployment design](docs/discovery/02-durable-execution-engine.md#L746)).

In either deployment, live functions and closures don’t cross the Temporal boundary as JSON. The IR carries **data and references**; the worker deployment supplies **code**. Parameters that are data belong in the IR (or run input/state); secrets and live clients do not—they must be resolved at runtime.
