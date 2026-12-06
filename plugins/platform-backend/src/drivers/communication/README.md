# @ai-crew-suite/plugin-tool-communication-backend

> Core Developer Documentation for the AI Crew Suite platform.

## Overview

This package is the **core module for the communication integration group**. It owns the provider-neutral chat contract and tool surface, and resolves a concrete vendor driver that a sibling extension package registers through an extension point at boot time. It contains no vendor code and no vendor dependencies.

> **Core governance boundary (Open WebUI Channels review, Findings #1–#10):** Vendor drivers (`slack`, `teams`, `google-chat`, `webex`, `discord`, `mattermost`, `rocket-chat`, `telegram`, `email`, `pagerduty`, `opsgenie`) are **thin, stateless transport adapters** — vendor webhook verification, payload normalization, and a single outbound post/update call. All shared-channel governance is implemented once in core and enforced here before any driver call: thread-to-session mapping and passive (explicit-trigger-only) invocation, per-turn speaker identity with fresh turn-scoped OBO credentials (no credential carryover), the four-check audience-equivalence gate with publication-time re-verification, safe status stubs with `notifyUser` / authenticated Backstage handoff (`3.6.PL-05`), split bounded read capabilities (`comms.listChannels` / `comms.searchMessages` / `comms.readThread`), signed version-bound approval cards (`sendApprovalRequest`, `SD-13`, `3.6.PL-03`), durable `(tenantId, adapterId, eventId)` ingress dedupe before ACK, and honest `delivery_unknown` states. See `docs/discovery/04 §Shared-Channel Core Governance`, `docs/discovery/02 §Shared-Channel Thread-to-Session Mapping`, `docs/discovery/06 §Shared-Channel Control-Plane Surface`, and the `E2E-CH-01` acceptance scenario in `docs/discovery/07`.

Real-time chat is deliberately separate from transactional work tracking. See `@ai-crew-suite/tool-project-management-core` for Jira and Linear.

### Core Responsibilities

- **Backend module registration**: Registers `aiCoreBackendModuleCommunication` as an `ai-core` backend module using `createBackendModule`.
- **Extension point**: Exposes `communicationDriversExtensionPoint` so sibling modules can register `CommunicationDriver` implementations.
- **Driver resolution**: Selects the active driver from the runtime registry using `ai.integrations.communication.provider`.
- **Stable tool registration**: Registers `communication.channel.lookup`, `communication.channel.history`, and `communication.message.post` through the system tool extension points.

## Available Driver Modules

| Package | Driver ID |
| --- | --- |
| `@ai-crew-suite/plugin-tool-communication-backend-module-slack` | `slack` |

## Configuration

This package owns only the driver selector. Connection details are owned by the sibling driver packages.

```yaml
ai:
  integrations:
    communication:
      provider: slack
```

Install the core module alongside the driver module you selected:

```ts
backend.add(import('@ai-crew-suite/plugin-tool-communication-backend'));
backend.add(import('@ai-crew-suite/plugin-tool-communication-backend-module-slack'));
```

Boot fails with an explicit error when the selected identifier has no registered driver.

## Authoring a New Driver Module

1. Create a workspace directory under `plugins/tools/communication/<provider>`.
2. Implement `CommunicationDriver` from `@ai-crew-suite/plugin-tool-communication-backend` (or its shared node types).
3. Depend on `communicationDriversExtensionPoint` in `createBackendModule` and call `registerDriver` during initialization.
4. Own `ai.integrations.communication.<provider>` in your package's `config.d.ts`.

## Local Development Workflow

```bash
yarn install --refresh
yarn turbo run build --filter=@ai-crew-suite/plugin-tool-communication-backend
yarn turbo run lint --filter=@ai-crew-suite/plugin-tool-communication-backend
yarn turbo run test --filter=@ai-crew-suite/plugin-tool-communication-backend
```

## Compliance and Licensing

Copyright © 2026 The AI Crew Suite Authors.
Licensed under the **Apache License, Version 2.0**.
