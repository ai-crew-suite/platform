# Using `@mentions` and Backstage Entity Page Context

In addition to context sources declared by workflow authors, developers using **AI Crew Suite** in Backstage can attach Backstage context to workflow runs in two ways:

1. **Interactive `@mentions`:** Referencing Catalog entities, TechDocs pages, or Kubernetes workloads directly in the Run Launch form or follow-up/clarification prompts.
2. **Entity Page Context:** Launching workflows directly from a Backstage Catalog entity page, which automatically pre-populates that entity's context.

## Attaching Context with `@mentions`

When launching a workflow run or responding to a clarification/follow-up prompt in the Backstage UI, type `@` followed by the source kind and Backstage entity reference:

```text
@<kind>:<namespace>/<name>
```

If you omit `<namespace>/`, it defaults to `default` (for example, `@catalog:component/payments-api` resolves `component:default/payments-api`).

## Supported Mention Prefixes

| Prefix | Example | What Gets Attached |
| --- | --- | --- |
| **`@catalog:`** | `@catalog:component/payments-api` | Entity metadata, ownership, lifecycle, dependencies, and links from Software Catalog. |
| **`@techdocs:`** | `@techdocs:component/payments-api` | Rendered plain-text documentation from the entity's TechDocs site. |
| **`@kubernetes:`** | `@kubernetes:component/payments-api` | Live deployment replica status, pod phases/restarts, services, and recent warning events. |

## How Mention Resolution Works

1. **Permission-Checked Preview:** As you select or add a mention, the UI calls `GET /api/prompt-context/mentions/resolve` on `@ai-crew-suite/plugin-prompt-context-backend`. Mentions are resolved using your Backstage user credentials—if you do not have permission to view an entity or if it does not exist, no metadata is leaked.
2. **Removable Context Chips:** Resolved mentions appear as removable context chips on the launch or clarification form so you can review attached sources before submitting.
3. **Audit & Provenance Tracking:** Attached sources are validated during run admission (`POST /api/ai-crew-suite/runs`) and recorded in the run's source provenance log, visible in the Run Inspector.

## Decorating Catalog Entity Pages

`@ai-crew-suite/plugin-platform` provides a Backstage New Frontend System entity tab extension (`EntityContentBlueprint`) so developers can launch and inspect agentic workflows directly from any Catalog entity page (`Component`, `API`, `System`, `Resource`, etc.).

## Automatic Entity Pre-Population

When a developer opens the **AI Workflows** tab on an entity page (such as `component:default/payments-api`):

- The plugin reads the active entity via `useEntity()` from `@backstage/plugin-catalog-react`.
- It automatically pre-populates default context chips for that entity (`catalog` metadata plus optional `techdocs` and `kubernetes` context).
- Developers can toggle off any pre-populated chips or add additional `@mentions` before launching the workflow.

## Enabling the Entity Tab in Your Backstage App

If you are using Backstage's New Frontend System with automatic extension discovery, `@ai-crew-suite/plugin-platform` registers its entity content extension automatically.

The registered extension ID is
`entity-content:ai-crew-suite/workflows`. The existing standalone control-plane page
is `page:ai-crew-suite/run-inspector` at `/ai-crew-suite/runs`.

To customize its route path, tab title, or entity filter in `app-config.yaml`:

```yaml
app:
  extensions:
    - entity-content:ai-crew-suite/workflows:
        config:
          path: /ai-workflows
          title: AI Workflows
          filter:
            kind:
              - Component
              - API
              - System
```

If you omit `filter`, the **AI Workflows** tab appears on all Catalog entity pages by default.

Legacy `createApp` applications can mount the exported content component inside
their Catalog entity layout:

```tsx
import { EntityLayout } from '@backstage/plugin-catalog';
import { EntityAiWorkflowsContent } from '@ai-crew-suite/plugin-platform';

<EntityLayout.Route path="/ai-workflows" title="AI Workflows">
  <EntityAiWorkflowsContent />
</EntityLayout.Route>;
```

## Precedence & Merging Behavior

When a run starts or resumes from a clarification prompt, **AI Crew Suite** merges context sources from all three entry points:

1. **Workflow-declared sources** (`StepPromptContextSpec` in `createWorkflow()`)
2. **Entity-page pre-populated sources** (`useEntity()`)
3. **User-attached `@mentions`** (from the launch or clarification form)

Duplicate `(kind, sourceId, sourceRevision)` entries are automatically deduplicated before assembly, and all sources share the turn's character budget (`totalBudgetChars`) and `RedactionEngine` scrubbing rules.