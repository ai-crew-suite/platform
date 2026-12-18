# RFC-401: Standalone Capability Driver Packages and CLI-Scaffolded Thin Worker Shell

- **Status:** Draft
- **RFC ID:** `RFC-401`
- **Date:** 2026-12-18
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Related ADRs:** ADR-007, ADR-011, ADR-015, ADR-020, ADR-021, ADR-024, ADR-025
- **Dependent REQ IDs:** REQ-400, REQ-401, REQ-417

## Summary

External capability and tool integrations (including `@ai-crew-suite/driver-github`, `@ai-crew-suite/driver-jira`, and organization-internal `@acme/driver-*` packages) are distributed as standalone, framework-agnostic npm packages. A driver package declares capability schemas and authentication requirements, and contains only the execution handlers needed by a worker. It is not a Backstage backend plugin and does not depend on the Backstage backend application.

Adopting organizations compose drivers into a thin, user-owned execution-worker application through `createExecutionWorker()`. The CLI scaffolds this application rather than requiring organizations to fork or clone `apps/execution-worker`.

## Motivation

Capability execution is part of Zone D and runs in `apps/execution-worker`, a dedicated out-of-process Temporal worker process. `SD-02` and [ADR-020](../adr/ADR-020-control-plane-and-worker-topology.md) prohibit this worker from importing `@backstage/backend-plugin-api` and prohibit co-locating the worker inside the Backstage backend process. A standalone npm package with no Backstage runtime dependency is therefore the deployable unit that can execute consistently in a worker, remain unit-testable outside Backstage, and be reused across official and enterprise distributions.

Standalone packages also make supply-chain controls practical:

- published packages can be signed and pinned by immutable package version or digest;
- manifests and package digests can be verified before registry admission;
- drivers can be unit-tested directly against `CapabilityGateway` and redaction/egress implementations without booting Backstage;
- CI can run capability fixtures against both HTTP and subprocess handler contracts independently of control-plane services.

These properties align with [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md).

When an integration also provides a user interface, UI code belongs in a separate Backstage frontend plugin. Rich staged-approval diffs, custom connection onboarding cards, entity-page trigger cards, and specialized artifact viewers must not be bundled into the capability worker package. The frontend plugin consumes the same capability and run contracts but has no execution authority.

Organizations must not fork or clone `apps/execution-worker` to add custom drivers. Repeated forks would create merge conflicts with platform worker-runtime upgrades and could accidentally diverge on Temporal, security, redaction, and observability behavior. The supported model follows Backstage's thin-app-shell pattern: organizations own a small application module, declare official and internal drivers, and inherit runtime behavior from `@ai-crew-suite/execution-worker`.

## Proposed Design

### 1. Capability Driver Package Contract (`@ai-crew-suite/driver-*`)

Each driver is a pure TypeScript npm package. Runtime dependencies are limited to `@ai-crew-suite/workflow-core` and `@ai-crew-suite/capability-adapter`; a driver MUST NOT depend on Backstage backend APIs.

A package exports a declarative `CapabilityDriverModule`:

```typescript
export interface CapabilityDriverModule {
  readonly driverId: string;
  readonly version: string;
  readonly capabilities: readonly CapabilityDefinition[];
  readonly handlers: Readonly<Record<string, CapabilityHandler>>;
  readonly manifestDigest?: string;
}

export interface CapabilityDefinition {
  readonly capabilityId: string;
  readonly category: FixedCapabilityCategory;
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  readonly idempotency: IdempotencyClassification;
  readonly sideEffect: SideEffectClassification;
  readonly auth: DeclarativeAuthRequirement;
}
```

The category comes from the fixed platform category taxonomy, and the idempotency and side-effect classification uses the orthogonal governance fields established by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md). Schema and classification changes require a new semantic or manifest version as defined by the driver admission contract.

The declarative authentication section contains only provider metadata:

```typescript
export type DeclarativeAuthRequirement =
  | {
      readonly providerType: 'oauth2';
      readonly oauth2Dialect?: 'rfc6749-standard' | 'json-basic-auth' | 'rotating-refresh-discovery' | 'nested-user-token';
      readonly dialectOverrides?: Readonly<Record<string, unknown>>;
      readonly requiredScopes: readonly string[];
      readonly allowedApiOrigins: readonly string[];
    }
  | {
      readonly providerType: 'custom';
      readonly authProtocol: 'custom';
      readonly dialectId: string;
      readonly requiredScopes: readonly string[];
      readonly allowedApiOrigins: readonly string[];
    };
```

The package manifest MUST NOT contain `clientSecret`, private keys, live tokens, or token-exchange logic. Secret acquisition and exchange remain under the Token Broker and the controls in [ADR-024](../adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md) and [ADR-025](../adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md).

Every handler has an isolated kind:

```typescript
export type CapabilityHandler =
  | {
      readonly kind: 'http';
      readonly invoke(
        context: HttpHandlerContext,
        input: unknown,
      ): Promise<unknown>;
    }
  | {
      readonly kind: 'subprocess';
      readonly invoke(
        context: SubprocessHandlerContext,
        input: unknown,
      ): Promise<unknown>;
    };

export interface HttpHandlerContext {
  readonly secretEnvelope: SecretEnvelope;
  readonly fetch: ThinFetch;
  readonly destinationOrigin: string;
  readonly redaction: RedactionEngine;
}

export interface SubprocessHandlerContext {
  readonly nonSecretInput: unknown;
  readonly sandboxPolicy: SubprocessSandboxPolicy;
}
```

The `http` handler receives a `SecretEnvelope` only through the thin `fetch` wrapper. The wrapper validates `destinationOrigin` against `allowedApiOrigins`, performs or broker-delegates authentication, and hands back scrubbed or redacted results. The driver MUST NOT log, serialize, or transform the secret envelope outside that wrapper.

The `subprocess` kind receives only non-secret inputs and is allowed only by an admitted sandbox policy. It MUST NOT receive credential material or a secret-enveloped fetch implementation.

For each capability, the gateway validates canonical input, evaluates policy and standing, resolves credentials, dispatches the registered handler, applies output projection and redaction, and records audit/telemetry metadata. A provider SDK may be used only behind the package handler boundary and is not a substitute for gateway evaluation.

### 2. Publishable Worker Runtime Builder (`@ai-crew-suite/execution-worker`)

The execution-worker package exposes a Backstage-style runtime builder:

```typescript
import { createExecutionWorker } from '@ai-crew-suite/execution-worker';

const worker = createExecutionWorker({
  taskQueue: 'capabilities',
  workerName: 'enterprise-worker',
});

worker.addDriver(githubDriver);
worker.addDriver(internalAcmeDriver);
worker.addWorkflow(orderProcessingBundle);

await worker.start();
```

The builder is analogous to `createBackend()` plus `backend.add(...)`. It:

- validates and freezes admitted capability registries and slash-prompt registries;
- verifies each driver's manifest signature and semantic/content digest under the manifest format selected by this RFC before admission;
- rejects duplicate `driverId`, capability ID, or slash-prompt names;
- binds `TokenBrokerClient`, `PromptContextClient`, `RunStore`, and telemetry ports;
- registers HTTP and subprocess handlers with `CapabilityGateway`;
- registers workflow bundles and activities; and
- starts the configured Temporal polling loop.

Invalid configuration or registry collisions fail closed during startup. The admitted registries are immutable after boot. `createExecutionWorker()` is usable outside Backstage and MUST NOT introduce a Backstage backend dependency.

### 3. CLI-Scaffolded Thin Worker Shell (`npx @ai-crew-suite/cli create-worker`)

The CLI command generates an organization-owned application with approximately 30 lines of TypeScript application wiring:

```bash
npx @ai-crew-suite/cli create-worker \
  --name acme-worker \
  --drivers github,jira,@acme/driver-asset-manager
```

The template includes:

```text
apps/acme-execution-worker/
  src/
    index.ts
  Dockerfile
  package.json
  tsconfig.json
  worker.config.yaml
```

The generated TypeScript shell combines official and internal packages:

```typescript
import { createExecutionWorker } from '@ai-crew-suite/execution-worker';
import { githubDriver } from '@ai-crew-suite/driver-github';
import { jiraDriver } from '@ai-crew-suite/driver-jira';
import { acmeAssetDriver } from '@acme/driver-asset-manager';
import { orderProcessingWorkflow } from './workflows/order-processing';

const worker = createExecutionWorker({
  taskQueue: process.env.AI_CREW_WORKER_TASK_QUEUE!,
  workerName: 'acme-worker',
});

worker.addDriver(githubDriver);
worker.addDriver(jiraDriver);
worker.addDriver(acmeAssetDriver);
worker.addWorkflow(orderProcessingWorkflow);

await worker.start();
```

The generated `Dockerfile` follows [ADR-024](../adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md): set `PR_SET_DUMPABLE=0`, drop `CAP_SYS_PTRACE`, and run as an unprivileged UID. The shell may add organization-specific workflows, drivers, telemetry configuration, and deployment assets, but it is not a fork of the platform runtime package.

The CLI template is versioned alongside the runtime. Its upgrade path MUST preserve the package API, regenerate or compare template diffs, and verify that upgrading the platform package does not require copying or merging platform source. Template maintenance can be release-tested against a generated enterprise fixture.

### 4. Optional Companion Backstage UI Plugins

A companion integration UI is packaged separately and can be delivered as an ordinary Backstage frontend plugin or frontend module. Companion widgets are limited to non-secret presentation, onboarding, and workflow triggering; raw API keys, `clientSecret` values, and vault bindings MUST NOT enter Backstage UI state. The canonical six use cases from [Pairing Tool Drivers with Frontend Plugins](../guides/pairing_tool_drivers_with_frontend_plugins.md) are:

- **Rich Staged-Approval Previews (`stage` to `commit`):** a Terraform or Kubernetes integration may replace raw approval JSON in the Run Inspector with a React preview card that renders a readable resource, Terraform plan, or manifest diff before approval.
- **Custom Connection / Workspace Onboarding:** Slack or Atlassian integrations may add a connection settings card that guides users through multi-tenant workspace or Jira-site OAuth selection without exposing `clientSecret` or vault bindings.
- **Entity-Page Trigger Widgets:** PagerDuty or Sentry integrations may add an alert card to a Catalog Entity Page with a trigger button that starts a workflow pre-populated with the incident ID.
- **Specialized Artifact / Output Viewers:** A Snyk or Trivy integration may provide a Backstage viewer for a large report in `ArtifactSink`, such as a filterable CVE table, instead of rendering raw JSON.
- **Interactive Parameter & Resource Pickers (Workflow Launch Forms):** an integration may register custom schema form widgets that dynamically populate Jira projects, GitHub repositories or branches, AWS regions, or Kubernetes namespaces using the user's Backstage session.
- **Domain-Specific Clarification & Human-in-the-Loop Input Cards:** when an agent suspends with `CLARIFICATION_REQUIRED`, a companion component may render domain-specific selectors with matching resource status or diff details rather than a generic text prompt.

The companion plugin reads manifest schemas and run state through typed Backstage APIs, but it never imports the worker driver package or executes capability handlers. It MUST NOT carry credentials or receive raw secret-envelope state.

UI and worker package versions should be release-coupled when a schema or staged-preview contract changes, but they remain independently deployable packages.

## Open Questions & Verification Plan

The following items must be resolved before moving this RFC from `Draft` to `Accepted`:

- What is the canonical driver-manifest signature and digest format under [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md), including key rotation and offline verification behavior?
- How does `platform-backend` discover admitted capability schemas and slash-prompt registries for preflight validation and UI rendering: worker-reported publication, a shared registry, an OCI artifact index, or another immutable source?
- How are official and internal package names, semver compatibility, trust anchors, and digest allow-lists admitted and displayed by the control plane?
- What is the CLI template upgrade contract, and how are generated package and Dockerfile changes kept synchronized across CLI/runtime releases?
- Should `addWorkflow()` accept a workflow bundle, a bundle reference, or both while preserving immutable revision and handler-digest pinning?
- What minimum `subprocess` sandbox policy is portable across container and non-container deployments?
- How are `http` origin allow-lists composed across the driver declaration and deployment policy so that a package cannot weaken a platform or tenant origin boundary?
- How does the control plane prove that a worker served registry version matches the run's pinned capability/driver digest?

Verification is complete when all of the following pass:

- unit tests prove standalone official and internal drivers execute against `CapabilityGateway` without booting Backstage;
- a generated enterprise shell starts with official and internal drivers and a hardened Dockerfile;
- a package with a missing, invalid, or mismatched manifest digest fails worker startup;
- an HTTP handler cannot route beyond its declared `allowedApiOrigins`;
- a subprocess handler cannot receive a `SecretEnvelope`;
- redaction is applied before driver errors cross the worker boundary;
- duplicate capability and slash-prompt registrations fail worker boot;
- an upgrade fixture changes only runtime package versions and template wiring while preserving an existing thin-shell application;
- companion Backstage frontend plugins can render approval and artifact contracts without importing execution-worker or driver runtime packages.
