# RFC-008: Voice Ingress, Out-of-Process Voice Worker, and Barge-In Bridging

- **Status:** Accepted
- **RFC ID:** `RFC-008`
- **Originating Subsystem:** 06 Backstage Control Plane
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning & Inference Runtime, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Related Candidates:** SD-05
- **Related Capability Map IDs:** `3.2.UR-03`, `3.3.UR-03`, `3.6.UR-03`
- **Dependent REQ IDs:** REQ-238, REQ-324, REQ-326, REQ-634
- **Target ADR(s):** ADR-016

## 1. Problem Statement & Constraints

SD-05 asks whether voice interaction — speech-to-text ingress, barge-in (interrupting an assistant mid-speech, e.g. *"Wait, check a different service"* → `steer`; *"Stop"* → `abort`), and spoken voice output — belongs in the first public release, and if so, how the fast real-time voice interface bridges to the durable Temporal workflow engine. The capability map splits this across `3.2.UR-03` (voice-to-Temporal barge-in bridging, Subsystem 02), `3.3.UR-03` (voice input pipeline and voice output mode, Subsystem 03), and `3.6.UR-03` (voice ingress, Subsystem 06).

Two candidate transports are on the table. Micdrop (WebSockets, `@micdrop/server` + `@micdrop/web`/`@micdrop/react`, optional `@micdrop/webrtc`) supports 1:1 push-to-talk and full-duplex voice with continuous VAD, spoken progress updates, and barge-in over WebSockets; no SFU, UDP range, or TURN is required, and push-to-talk is an optional mute/unmute UI mode. LiveKit (WebRTC SFU: `livekit-server` Go daemon plus Redis, UDP `50000–60000`/TURN, `@livekit/agents` worker daemon via `cli.runApp(...)` spawning a child process per session) adds multi-party Rooms (1 chat drawer session or 1 active Temporal workflow = 1 Room, with a WebRTC Data Channel for structured updates), semantic turn detection, and UDP resilience. Neither transport decision is required at launch: the platform invariant is that audio stays in the voice layer and Temporal receives only finalized, scrubbed text and control signals.

Constraints: CD-04 (deterministic workflows; all non-deterministic I/O in Activities; no live audio inside Temporal), CD-08 (no raw secrets/credentials in history), CD-12 (new providers require zero core changes; core never switches on provider identity), SD-02 / RFC-200 (dedicated out-of-process workers; Backstage is a Temporal client only), ADR-006 (Redis is ephemeral transport only), ADR-008 / RFC-004 (mandatory `RedactionEngine` scrubbing; secret-free `AuditLogSink`), ADR-010 / RFC-006 (`AgentStreamPart` SSE protocol; `spokenSummary` carrier), RFC-002 (idempotent signals), RFC-201 / RFC-400 (identity, authorization, fail-closed), ADR-001 (single-organization tenancy).

## 2. Proposed Architecture & Shared Contracts

### 2.1 Topology

A dedicated out-of-process **Voice Worker** deployment (SD-02 / RFC-200 style) hosts the provider adapters (Micdrop WebSocket server, or `@livekit/agents` WebRTC room worker). It is never inside the Backstage backend process and never inside Temporal Activities. The browser connects directly to the Voice Worker (or, for LiveKit, to the SFU which forwards to the Voice Worker). The Backstage backend is the control plane for session minting and redacted signal dispatch; Temporal is the coordination spine for durable state. No worker-to-worker routing and no Redis Pub/Sub coordination are required at launch (ADR-006).

```text
Browser (chat drawer)
  |  POST /api/agent/voice/sessions        (Backstage identity, RFC-201)
  v
Backstage backend (Subsystem 06) -- VoiceProviderExtensionPoint.createSession()
  |  session JWT { sub, tenantId, workflowId, sessionId, provider }
  |  + connection metadata (wss:// URL | LiveKit room URL + room token)
  v
Browser <-- audio (PCM/Opus, never in core/Temporal) --> Voice Worker
  |                                                         |  POST /api/agent/voice/sessions/:sessionId/signals
  |                                                         v  (session JWT, finalized text/command)
  |                                                     Backstage control plane
  |                                                       |-- RedactionEngine scrub (ADR-008/RFC-004)
  |                                                       |-- AuditLogSink record (RFC-004)
  |                                                       |-- authorization check (RFC-400)
  |                                                       `-- idempotent steer/abort signal (RFC-002)
  |                                                                             v
  |                                                                         Temporal workflow
  v
SSE AgentStreamPart stream (RFC-006) -- spokenSummary --> useVoiceSession()
                                                                  `-- voiceClient.speak(spokenSummary)
```

### 2.2 Session handshake (`VoiceProviderExtensionPoint` — Subsystem 06)

1. The frontend calls `POST /api/agent/voice/sessions` with `workflowId` and Backstage user identity (RFC-201).
2. The control plane verifies caller authorization to steer/abort `workflowId` (RFC-400, fail-closed per CD-07).
3. The control plane delegates to the active `VoiceProviderExtensionPoint`: `createSession({ user, workflowId, tenantId })`.
4. The control plane returns a short-lived signed session JWT (`{ sub, tenantId, workflowId, sessionId, provider }`) plus provider connection metadata: for Micdrop, the `wss://` Voice Worker URL; for LiveKit, the LiveKit room URL plus a room token, with `workflowId` embedded in the room metadata.

```typescript
interface VoiceSessionRequest {
  /** Temporal workflow to steer/abort over voice. */
  workflowId: string;
}

interface VoiceSessionResponse {
  /** Short-lived signed JWT bound to user, tenant, workflow, and provider. */
  sessionJwt: string;
  sessionId: string;
  provider: string;
  /** Provider connection metadata, e.g. wss:// Voice Worker URL or LiveKit room URL + room token. */
  connection: Record<string, string>;
}

interface VoiceProviderExtensionPoint {
  createSession(input: {
    user: BackstageUserInfo;
    workflowId: string;
    tenantId: string;
  }): Promise<VoiceSessionResponse>;
}
```

### 2.3 Zero raw audio in core or Temporal (`3.2.UR-03`)

Audio streams directly between the browser and the Voice Worker (or LiveKit SFU → Voice Worker). Raw PCM/Opus frames never cross the core extension interface and never enter Temporal workflow history (CD-04). The extension contract emits only domain events and accepts outbound speech intents:

```typescript
type VoiceDomainEvent =
  | { type: 'onTranscriptFinalized'; text: string }
  | { type: 'onBargeIn' }
  | { type: 'onControlCommand'; command: 'steer' | 'abort' };

interface VoiceClientControl {
  speak(conciseText: string): Promise<void>;
  cancelSpeech(): Promise<void>;
}
```

### 2.4 Inbound barge-in and redacted signal dispatch

On user utterance or interruption (`onTranscriptFinalized`, `onBargeIn`, `onControlCommand('steer' | 'abort')`), the Voice Worker sends the finalized text/command with its session JWT to `POST /api/agent/voice/sessions/:sessionId/signals`. The control plane verifies the session JWT and caller authorization (RFC-201, RFC-400), runs mandatory `RedactionEngine` scrubbing (ADR-008 / RFC-004) on finalized transcript text, emits a secret-free `AuditLogSink` record (RFC-004), and dispatches an idempotent `steer` (with scrubbed instruction) or `abort` signal to Temporal (RFC-002). The Voice Worker never signals Temporal directly; the control-plane endpoint is the single dispatch path.

### 2.5 Outbound speech and instant client barge-in (`3.3.UR-03`, RFC-006)

When a turn runs with `voiceMode: true`, Subsystem 03 instructs the model to emit a concise, speech-friendly `spokenSummary` alongside full visual/structured output in `AgentStreamPart` (RFC-006). `useVoiceSession()` in the Backstage frontend bridges `spokenSummary` over its already-open client session via `voiceClient.speak(spokenSummary)` — zero worker-to-worker routing, no Redis Pub/Sub (ADR-006) — and immediately calls `voiceClient.cancelSpeech()` locally upon `onBargeIn`, so interruption is instant even while the authoritative `steer`/`abort` signal round-trips through §2.4.

### 2.6 Progressive UI enhancement (`VoiceClientExtensionPoint`)

The frontend contract exposes uniform state, controls, and a capabilities manifest so the chat drawer conditionally surfaces multi-party room invites or WebRTC telemetry without forcing lowest-common-denominator compromises (core never switches on provider identity, CD-12):

```typescript
type VoiceSessionState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

interface VoiceProviderCapabilities {
  supportsPushToTalk: boolean;
  supportsDuplex: boolean;
  supportsMultiPartyRooms: boolean;
  supportsNetworkTelemetry: boolean;
}

interface VoiceClientExtensionPoint {
  capabilities(): VoiceProviderCapabilities;
  state(): VoiceSessionState;
  start(): Promise<void>;
  stop(): Promise<void>;
  interrupt(): Promise<void>;
  setMuted(muted: boolean): void;
}
```

Launch scope includes the two extension points, the session/signal endpoints, `spokenSummary` bridging, and redacted signal dispatch. The concrete first-party Micdrop and LiveKit provider plugins and Voice Worker adapters are deferred (`DF-20`, `DF-21` in RELEASE-SCOPE §4) and must conform to these contracts with no core changes.

## 3. Alternatives Considered & Trade-offs

### Option A: Transport-agnostic extension points + out-of-process Voice Worker; concrete plugins deferred (Recommended — adopted)

- **Pros:** Unblocks SD-05 without locking in media infrastructure; both transports share one operational boundary; core owns auth, redaction, audit, and signal dispatch while plugins own session lifecycle and audio transport; progressive enhancement via the capabilities manifest; adapters arrive post-launch with zero core changes.
- **Cons / Risks:** Voice transport is not usable end-to-end until a `DF-*` adapter ships; the extension contracts must be kept genuinely transport-neutral to avoid leaks (audio buffers, room semantics).

### Option B: Embedded Micdrop in-process in the Backstage backend

- **Pros:** Zero extra daemons, UDP rules, or worker deployments; simplest STT/TTS wiring; sticky-session horizontal scaling with existing replicas.
- **Cons / Risks:** Couples real-time audio I/O and server-side VAD/noise suppression (Silero ONNX, RNNoise WASM) to Backstage's event loop; incompatible operational boundary with LiveKit, which cannot be embedded; invites audio through the control plane.

### Option C: LiveKit as the launch transport

- **Pros:** Most sophisticated capability: multi-party Rooms for incident response, semantic turn detection, WebRTC/UDP resilience, Data Channel structured updates.
- **Cons / Risks:** Dedicated Go SFU + Redis + UDP/TURN networking + per-session child-process workers is a heavy launch operational commitment for an internal developer platform; self-hosting gaps (global mesh, managed inference, token revocation) rarely matter for 1-on-1 rooms but the footprint does.

### Option D: Direct Voice Worker → Temporal signals; worker-to-worker speech routing

- **Pros:** Fewer hops; lowest inbound latency.
- **Cons / Risks:** Bypasses ADR-008/RFC-004 redaction, `AuditLogSink` audit, and RFC-400 authorization; Redis Pub/Sub routing by `sessionId` or a `speakResponseActivity` adds a coordination bus ADR-006 reserves as ephemeral-only. Rejected at launch.

## 4. Failure Modes, Security & Operational Impact

- **Determinism:** No audio, VAD, STT/TTS, or WebRTC code runs in workflow code or Temporal Activities. The Voice Worker only emits domain events; the control plane only dispatches idempotent signals (RFC-002). Replay is unaffected.
- **Redaction / ZDR:** Finalized transcripts are scrubbed by `RedactionEngine` (ADR-008 / RFC-004) before any Temporal signal or audit record; `spokenSummary` passes the ADR-008 `EventBroker` SSE redaction gate before serialization (RFC-006). Raw audio never enters history (CD-04, CD-08).
- **Authorization:** Session minting and signal dispatch both verify Backstage identity (RFC-201) and steer/abort authorization (RFC-400), fail-closed, with `tenantId` bound into the session JWT (ADR-001). Session JWTs are short-lived and scoped to one `workflowId`.
- **Token/latency budgets:** Barge-in cancellation is client-local and instant; the authoritative signal path adds one redacted control-plane hop by design. No latency, capacity, or retention thresholds are asserted here; `[TBD: threshold]` values belong in downstream `REQ-###` verification, not in this RFC.
- **Observability:** Voice turns correlate to runs via `workflowId`/`sessionId` metadata; telemetry follows OTel GenAI conventions and ADR-003 exporter rules. Network-quality telemetry is surfaced only when the active provider advertises `supportsNetworkTelemetry`.
- **Operational:** The Voice Worker is a separate deployment with its own scaling/health posture; Backstage's event loop is isolated from audio compute. LiveKit's SFU/Redis/UDP footprint is deferred with its adapter (`DF-21`), not absorbed into the launch topology.

## 5. Open Questions & Resolution Checklist

- [x] Does voice ship at launch, and in what form? — Resolved by ADR-016: extension points, session/signal contracts, `spokenSummary` bridging, and redacted dispatch ship at launch; concrete Micdrop and LiveKit plugins/adapters are deferred (`DF-20`, `DF-21`).
- [x] Where does audio execute? — Resolved by ADR-016: dedicated out-of-process Voice Worker (SD-02 / RFC-200 style), never in Backstage or Temporal Activities.
- [x] How does barge-in reach Temporal? — Resolved: Voice Worker → control-plane signal endpoint → redacted idempotent `steer`/`abort` signal (RFC-002, RFC-004).
- [x] How does outbound speech reach the user? — Resolved: `spokenSummary` in `AgentStreamPart` (RFC-006), bridged client-side by `useVoiceSession()`; no worker-to-worker routing.
- [ ] Session JWT lifetime, audience, and Voice Worker admission details — for downstream `REQ-###` in Subsystem 06.
- [ ] `spokenSummary` length/style guardrails and failure behavior when absent — for downstream `REQ-###` in Subsystem 03.

## 6. Subsystem Responsibility & Target REQ Mapping

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `02 Durable Execution Engine` | Receives idempotent `steer` / `abort` signals; owns barge-in signal semantics (`3.2.UR-03`) | `REQ-200`–`REQ-299` (TBD) |
| `03 Agent Reasoning & Inference Runtime` | Emits concise `spokenSummary` when `voiceMode: true`; voice input/output pipeline (`3.3.UR-03`) | `REQ-300`–`REQ-399` (TBD) |
| `06 Backstage Control Plane` | `VoiceProviderExtensionPoint`, `VoiceClientExtensionPoint` / `useVoiceSession()`, session + signal endpoints, voice ingress (`3.6.UR-03`) | `REQ-600`–`REQ-699` (TBD) |
| `07 Cross-Cutting NFRs/Security/Observability` | `RedactionEngine` scrubbing and secret-free `AuditLogSink` records for voice transcripts | `REQ-001`–`REQ-099` (TBD) |

## 7. Sources

- `docs/incoming/SPEECH.md` — SD-05; `3.2.UR-03`, `3.3.UR-03`, `3.6.UR-03`; Micdrop vs. LiveKit comparison; extension-point architecture; Voice Worker coordination patterns
- `docs/discovery/02-durable-execution-engine.md` — voice-to-Temporal boundary
- `docs/discovery/03-agent-reasoning-runtime.md` — voice input pipeline and voice output mode
- `docs/discovery/06-backstage-control-plane.md` — voice ingress and barge-in design
- `docs/discovery/07-nfrs-security-observability.md` — redaction and audit boundary for voice transcripts
