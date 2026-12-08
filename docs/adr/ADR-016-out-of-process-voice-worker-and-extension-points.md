# ADR-016: Out-of-Process Voice Worker and Extension Points

- **Status:** Accepted
- **Date:** 2026-12-04
- **Originating Subsystem:** 06 Backstage Control Plane
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning & Inference Runtime, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** RFC-008
- **Related Candidates:** SD-05; `3.2.UR-03`; `3.3.UR-03`; `3.6.UR-03`
- **Dependent REQ IDs:** REQ-238, REQ-315, REQ-326, REQ-634
- **Supersedes:** None

## Context

SD-05 (*Voice: STT ingress, barge-in, voice output mode*) left three questions open: whether voice interaction ships at launch at all, how a real-time voice interface bridges to the durable Temporal execution engine without putting live audio inside Temporal, and which voice transport (WebSocket push-to-talk / duplex, WebRTC SFU multi-party, or both) the platform should commit to. The candidate capabilities are `3.2.UR-03` (voice-to-Temporal barge-in bridging), `3.3.UR-03` (voice input pipeline and voice output mode), and `3.6.UR-03` (voice ingress in the Backstage control plane).

The voice design notes compare two concrete transports. Micdrop is a TypeScript/WebSocket library adequate for 1:1 push-to-talk and, as corrected in those notes, full-duplex voice with barge-in over WebSockets; it can be embedded in-process, but in-process server-side VAD/noise-suppression and STT/TTS round-trips then share the Backstage Node.js event loop. LiveKit is a WebRTC SFU architecture (`livekit-server` Go daemon plus Redis, UDP/TURN networking) with an `@livekit/agents` Node.js worker daemon that must run out-of-process per session, offering multi-party Rooms, semantic turn detection, and UDP resilience at the cost of a dedicated media plane. The notes also evaluate a single voice extension point with swappable provider plugins and progressive frontend enhancement, and a dedicated Voice Worker deployment that gives both providers an identical operational boundary.

Non-negotiable invariants constrain any choice: CD-04 (Temporal is the durable execution engine; non-deterministic I/O runs in Activities, never in workflow code or live inside an Activity's streaming loop), CD-08 (no raw secrets or live credentials in workflow state or Temporal history), SD-02 / RFC-200 (dedicated out-of-process workers; the Backstage backend is a Temporal client only and never executes workflows or Activities), ADR-006 (Redis is ephemeral transport only, never a system of record), ADR-008 / RFC-004 (mandatory `RedactionEngine` scrubbing and secret-free `AuditLogSink` records at every boundary), ADR-010 / RFC-006 (the canonical `AgentStreamPart` SSE wire protocol, including the `spokenSummary` carrier for speech-friendly text), RFC-002 (idempotent `steer` / `abort` signals), RFC-201 and RFC-400 (Backstage identity resolution, `PermissionsService` authorization, and fail-closed denials), and ADR-001 (single-organization tenancy; every session carries `tenantId`).

## Decision

Ship transport-agnostic voice extension points and the control-plane bridging contracts at launch (V1), in a dedicated out-of-process Voice Worker topology, while deferring the concrete first-party Micdrop and LiveKit provider plugins and Voice Worker adapters to post-launch deferrals (`DF-*`, recorded in RELEASE-SCOPE §4).

**Out-of-process Voice Worker topology.** Both Micdrop (WebSocket audio streaming) and LiveKit (`@livekit/agents` WebRTC room worker) execute in a separate out-of-process Voice Worker deployment (`SD-02` / RFC-200 style) — never inside the Backstage backend control-plane process and never inside Temporal Activities. This keeps Backstage's event loop isolated from real-time audio I/O, STT/TTS round-trips, and VAD/noise-suppression compute, and gives both providers an identical operational boundary: one worker deployment, configured by provider, whose adapters conform to the same session, signal, and speech contracts. The Voice Worker is a stateless/ephemeral real-time edge proxy; Temporal remains the coordination spine, and no live WebSocket or WebRTC call ever runs inside a Temporal Activity.

**In scope at launch (V1).**

1. Backstage backend `VoiceProviderExtensionPoint` (Subsystem 06): session handshake and JWT / room minting. The frontend calls `POST /api/agent/voice/sessions` with `workflowId` and Backstage user identity (RFC-201). The control plane verifies caller authorization to steer/abort `workflowId` (RFC-400), delegates to the active `VoiceProviderExtensionPoint` (`createSession({ user, workflowId, tenantId })`), and returns a short-lived signed session JWT (`{ sub, tenantId, workflowId, sessionId, provider }`) plus provider connection metadata (for example, the `wss://` Voice Worker URL for Micdrop, or the LiveKit room URL plus room token with `workflowId` metadata for LiveKit).
2. Backstage frontend `VoiceClientExtensionPoint` / `useVoiceSession()` hook (Subsystem 06): uniform state (`idle | listening | thinking | speaking | error`), controls (`start()`, `stop()`, `interrupt()`, `setMuted(muted)`), and a `VoiceProviderCapabilities` manifest (`{ supportsPushToTalk: boolean; supportsDuplex: boolean; supportsMultiPartyRooms: boolean; supportsNetworkTelemetry: boolean }`) so the chat drawer conditionally surfaces multi-party room invites or WebRTC telemetry without forcing lowest-common-denominator compromises.
3. `AgentStreamPart` `spokenSummary` field (RFC-006) for SSE-bridged outbound speech (Subsystem 03): when a turn runs with `voiceMode: true`, Subsystem 03 instructs the model to emit a concise, speech-friendly `spokenSummary` alongside full visual/structured output.
4. Control-plane redacted `steer` / `abort` Temporal signal dispatch (RFC-002, RFC-004): the Voice Worker sends finalized text/commands with its session JWT to `POST /api/agent/voice/sessions/:sessionId/signals`; the control plane runs mandatory `RedactionEngine` scrubbing (ADR-008 / RFC-004) on finalized transcript text, emits a secret-free `AuditLogSink` record (RFC-004), and dispatches an idempotent `steer` or `abort` signal to Temporal (RFC-002).

**Deferred post-launch (`DF-*`).** The concrete first-party Micdrop provider plugin and standalone Voice Worker adapter (WebSocket 1:1 push-to-talk / duplex voice; `DF-20`, RELEASE-SCOPE §4) and the concrete first-party LiveKit provider plugin and standalone Voice Worker adapter (WebRTC SFU media server plus out-of-process LiveKit room worker daemon for multi-party incident rooms and hands-free duplex voice; `DF-21`, RELEASE-SCOPE §4) are explicitly deferred. No concrete transport ships at launch; the extension points, session/JWT contract, redacted signal dispatch, and SSE-bridged speech contracts are the launch deliverable, and the deferred adapters must conform to them without core changes (CD-12).

**Zero raw audio in core or Temporal (`3.2.UR-03`).** Audio streams directly between the browser and the Voice Worker (or LiveKit SFU → Voice Worker). Raw PCM/Opus frames never cross the core extension interface and never enter Temporal workflow history (CD-04). The extension contract emits only domain events (`onTranscriptFinalized`, `onBargeIn`, `onControlCommand('steer' | 'abort')`) and accepts outbound speech intents (`speak(conciseText)`, `cancelSpeech()`).

**Inbound barge-in and redacted signal dispatch.** On user utterance or interruption, the Voice Worker sends the finalized text/command with its session JWT to the control-plane voice signal endpoint. The control plane — not the Voice Worker — owns redaction, audit, authorization, and Temporal signal dispatch, so no provider adapter can bypass ADR-008 / RFC-004 or RFC-400 policy evaluation.

**Outbound speech and instant client barge-in (`3.3.UR-03`, RFC-006).** `useVoiceSession()` bridges `spokenSummary` over its already-open client session via `voiceClient.speak(spokenSummary)` — requiring zero worker-to-worker routing and no Redis Pub/Sub coordination (ADR-006) — and immediately calls `voiceClient.cancelSpeech()` locally upon `onBargeIn`. Pattern A variants (Temporal Activity pushing to the Voice Worker, or Redis Pub/Sub routing by `sessionId`) are not adopted at launch.

## Alternatives Considered

1. **Embed Micdrop in-process inside the Backstage backend (rejected for launch).** Fits the current topology with zero extra daemons or UDP rules, and STT/TTS and VAD are simple to wire, but it couples real-time audio I/O, server-side VAD (Silero ONNX) / noise suppression (RNNoise WASM), and STT/TTS round-trips to Backstage's event loop, gives Micdrop a different operational boundary than LiveKit (which cannot be embedded), and invites future engineers to route audio through the control plane. Rejected in favor of the out-of-process Voice Worker, which both providers share.
2. **Ship LiveKit as the launch transport (rejected for launch; deferred as `DF-21`).** LiveKit offers the most sophisticated capability — WebRTC/UDP resilience, semantic turn detection, multi-party Rooms suitable for incident response — but requires a separate Go SFU daemon, Redis, UDP `50000-60000`/TURN networking, and a per-session child-process worker daemon. That media plane is a launch-costly operational commitment. The extension-point and capabilities-manifest contracts preserve it as a post-launch adapter with no core changes.
3. **Ship concrete Micdrop and LiveKit plugins at launch (rejected; deferred as `DF-20`/`DF-21`).** Committing to either transport at launch would spend the V1 operational budget on media infrastructure instead of the durable-execution and control-plane contracts, and would force the core to either lowest-common-denominator the two transports or leak transport details. Deferred; the launch contracts are designed so each adapter is a pure provider plugin.
4. **Direct Voice Worker → Temporal signal dispatch (rejected).** Letting the Voice Worker hold a `@temporalio/client` connection and signal workflows directly from session tokens bypasses control-plane redaction (ADR-008 / RFC-004), `AuditLogSink` audit records, and RFC-400 authorization. The control-plane signal endpoint is the single dispatch path.
5. **Worker-to-worker outbound speech routing via Redis Pub/Sub or a `speakResponseActivity` (rejected at launch).** Routing `conciseText` to whichever Voice Worker replica holds a session adds a coordination bus that ADR-006 reserves as ephemeral-only transport. SSE-bridged `spokenSummary` through the already-open frontend session (Pattern B) achieves outbound speech with zero worker-to-worker routing.

## Consequences

- Voice at launch is a contract deliverable, not a transport deliverable: SUBSYSTEM passes for 02, 03, 06, and 07 can write `REQ-###`s against `VoiceProviderExtensionPoint`, `VoiceClientExtensionPoint` / `useVoiceSession()`, `spokenSummary`, and the redacted signal endpoint immediately, with provider adapters arriving post-launch behind the same seams (`DF-20`, `DF-21`).
- The Voice Worker deployment inherits the SD-02 / RFC-200 operational model: separate container/deployment, outbound connections only, and no access to Backstage DI services. Signal dispatch stays in the control plane.
- Progressive UI enhancement is contractual: the chat drawer must key multi-party room invites and network telemetry off `VoiceProviderCapabilities`, never off provider identity strings, so a future LiveKit adapter lights up those surfaces with zero core changes.
- Barge-in latency is owned client-side: `cancelSpeech()` on `onBargeIn` keeps interruption instant even though the authoritative `steer` / `abort` signal round-trips through the redacted control-plane endpoint.
- Follow-up requirements: session JWT issuance/verification and expiry, `POST /api/agent/voice/sessions` and `POST /api/agent/voice/sessions/:sessionId/signals` authorization semantics, `spokenSummary` generation and redaction before SSE emission, and Voice Worker liveness/health signalling each need `REQ-###` coverage in their owning subsystem passes.

## Sources

- `docs/incoming/SPEECH.md` — SD-05, `3.2.UR-03`, `3.3.UR-03`, `3.6.UR-03`; Micdrop vs. LiveKit comparison; single extension point + plugin architecture; separate Voice Worker coordination
- `docs/discovery/02-durable-execution-engine.md` — voice-to-Temporal boundary
- `docs/discovery/03-agent-reasoning-runtime.md` — voice input pipeline and voice output mode
- `docs/discovery/06-backstage-control-plane.md` — voice ingress and barge-in design
- `docs/discovery/07-nfrs-security-observability.md` — redaction and audit boundary for voice transcripts
- `docs/rfc/RFC-008-voice-ingress-barge-in-and-worker-architecture.md` — normative contract
