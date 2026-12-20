# Token Broker Analysis Review

## Scope and status

This is a read-only architectural, security, regulated-compliance, usability, traceability, and execution-sizing review of `TOKEN_BROKER_ANALYSIS.md`.

It cross-checks:

- `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md`
- `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md`
- `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md`
- `docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md`
- `docs/rfc/RFC-401-standalone-capability-driver-packages-and-worker-shell.md`
- `docs/requirements/RELEASE-SCOPE.md`, especially `DF-32`
- the requirements in `docs/requirements/`
- older governing decisions cited by the plan, especially ADR-008, ADR-015,
  ADR-021, and ADR-022

No implementation change is recommended until the P0 blockers below are resolved.

## Executive conclusion

The trust split proposed by the analysis is directionally correct:

- a safe `token-broker-client`;
- a framework-neutral broker runtime;
- stateless OAuth2 providers;
- an isolated broker application;
- capability execution that receives only a short-lived, destination-bound credential; and
- Backstage ownership of the browser consent and connection-management surfaces.

The refactor should not begin as a mechanical move. The plan currently treats several unresolved semantics as settled, especially the private `SecretEnvelope` token primitive, the OAuth callback claim state machine, break-glass dual control and audit ordering, external-broker partial revocation, and KMS / PITR evidence. Moving files around those unresolved decisions would formalize ambiguity rather than remove it.

## 1. Security, vulnerability, compliance, and usability findings

### Security summary

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟠 HIGH | `TOKEN_BROKER_ANALYSIS.md` | 1268–1289 | Break-glass dual control is incorrectly optional, and audit ordering is not fail-closed; this contradicts REQ-053 and permits one shared token to make an unattributed mutation. | 10/10 |
| 2 | 🟠 HIGH | `TOKEN_BROKER_ANALYSIS.md` | 1304–1323, 1499–1542 | Disconnect, offboarding, and idle-sweep can report local completion while upstream provider revocation failed, contradicting REQ-642 and REQ-054. | 9/10 |
| 3 | 🟠 HIGH | `TOKEN_BROKER_ANALYSIS.md` | 1438–1464, 1839–1858 | The KEK / PITR runbook relies on rewrap evidence and a safe-deletion timestamp that the current broker cannot produce; old-key deletion could make backups undecryptable. | 10/10 |
| 4 | 🟠 HIGH | `packages/workflow-core/src/governance/broker-contracts.ts` | 74–104 | The plan declares the `SecretEnvelope` wire contract resolved, but no type or privileged wrapper currently carries / exposes the raw access token safely to the thin HTTP fetch layer. | 10/10 |
| 5 | 🟠 HIGH | `TOKEN_BROKER_ANALYSIS.md` | 1188–1210, 1907–1913 | Cloud KMS and Secret Manager SDK adapters are placed in core client/runtime packages, contradicting ADR-015/021's zero-vendor-SDK-in-core rule and materially widening supply-chain exposure. | 9/10 |
| 6 | 🟡 MEDIUM | `TOKEN_BROKER_ANALYSIS.md` | 1724–1743 | Callback state changes to `exchanging` conflict with ADR-027's required `pending` verification; verifier purge precedes exchange, and cookie-less `SameSite=Strict` tenant recovery is undefined. | 10/10 |
| 7 | 🟡 MEDIUM | `packages/capability-adapter/src/safe-execution.ts` | 217–267 | Current authenticated HTTP execution follows same-origin redirects and retains sensitive headers, contrary to REQ-431 and the planned `redirect: 'error'` invariant. | 9/10 |
| 8 | 🟡 MEDIUM | `TOKEN_BROKER_ANALYSIS.md` | 495–506, 1934 | Production workload mTLS/signed-JWT is stated as an invariant but no §4.6 item implements and verifies the authenticator, caller allowlist, key rotation, or token audience/issuer. | 9/10 |
| 9 | 🟡 MEDIUM | `TOKEN_BROKER_ANALYSIS.md` | 1547–1552 | The audit plan defers hash-chaining/WORM to the wrong RFC and undercovers consent-start/claim/failure, lookup/deny, callback exchange, sweep, and audit-intake failure events. | 9/10 |
| 10 | 🟡 MEDIUM | `TOKEN_BROKER_ANALYSIS.md` | 1059–1078 | Configuration migration is incomplete: `connectionLookupUrl`/static-token config is replaced by mode/baseUrl/provider fields without a compatibility, precedence, or explicit diagnostic matrix. | 8/10 |

### Highest-priority corrections before implementation

1. **Define the credential primitive, not only the DTO.** Specify one authenticated wire DTO—raw access token, token type, exact destination origin, issued/expiry timestamps, scope, and protocol version—and one privileged in-memory factory. The raw value must live in a private slot or WeakMap and be usable only through `fetchWithEnvelope(...)`; no exported `SecretEnvelope.secret` getter should exist. Add malformed DTO, expiration, wrong-origin, unknown protocol-version, and inspection/serialization canary tests.
   
2. **Make privileged action state transactional.** Require two distinct individually authenticated principals, freshness and revocation checks, and `operatorId`/`approverOperatorId`/`reason`/`ticketRef` for every admin action. Append attributable authorization and intent evidence before mutation; use a transactional outbox so a failed audit intake cannot yield a success response.
   
3. **Represent partial revocation honestly.** Introduce durable `revocation_pending` or `offboarding_incomplete` semantics and retry evidence. A local purge must never be rendered as "disconnected", "offboarded", or "erased" when provider revocation remains unverified. REQ-642 and REQ-054 are explicit on this point.
   
4. **Resolve the OAuth state machine.** Pick one authoritative claimant, define `pending → exchanging/failed/ completed` transitions, a claim lease, timeout recovery, and who may inspect each state. Keep the encrypted verifier available until verified exchange completion. Define cookie-loss routing with a bounded opaque, tenant-unrevealing recovery handle rather than weakening RLS.
   
5. **Treat KMS/PITR evidence as executable readiness, not documentation.** Add a provider-neutral health API with `kekId`, version, enabled state, scheduled-deletion time, region, and rotation metadata. Compute safe deletion only from actual PITR retention plus last-reference evidence; never advertise the runbook's response shape until implemented.

### Security and vulnerability audit

#### Boundary enforcement

The direction is sound, but static enforcement is incomplete as a release gate:

- `eslint-plugin-boundaries` covers imports, not package-manifest or transitive dependency edges.
- `dependency-cruiser` needs package-manifest, optional/peer dependency, exports/subpath, and negative-fixture coverage.
- The proposed rules must name `token-broker-client`, `token-broker-runtime`, `token-broker-providers`, and the broker composition root directly rather than grouping every `*-adapter`.
- Tests should not be categorically excluded from architecture fixtures if they prove forbidden imports fail at compile/lint time.
- Package-level exports must prevent consumers from reaching broker-private route, migration, storage, KMS, or provider implementations by deep path.

#### OAuth 2.0, PKCE, callback, redirect, and mix-up protections

The plan already covers several strong controls: state hashing, PKCE, issuer mix-up protection, exact provider-instance selection, open-redirect allowlists, replay prevention, atomic callback claim, pending consent caps, route rate limits, and log scrubbing.

The remaining gaps are:

- no complete state-transition protocol after the atomic claim;
- no durable exchange lease/recovery semantics after a broker failure;
- no tenant/principal source when `SameSite=Strict` removes the browser cookie;
- PKCE verifier purge occurs in the same transaction that still needs the verifier forwarded to the broker;
- missing upper bounds for state, code, verifier, provider-account, and callback parameters;
- no explicit requirement for `code_challenge_method=S256` at every OAuth preset;
- no callback fixed-redirect-URI pinning test against a provider configuration;
- token/account endpoint requests need the same URL, DNS/private-IP, no-redirect, timeout, and bounded-response rules as capability egress;
- using `GET` for a route that creates server-side consent state requires explicit CSRF, link-prefetch, crawler, and browser-extension mitigation.

#### Cryptographic envelope, AAD, and KEK lifecycle

The design needs a single normative envelope definition:

- AAD field names, canonical byte encoding, ordering, and version;
- algorithm identifiers for payload AEAD and DEK wrapping;
- wrapped-key and ciphertext schema/version;
- nonce uniqueness enforcement;
- key-ID allowlisting before every unwrap;
- unknown-key, unknown-version, unknown-algorithm, and malformed-envelope fail-closed behavior;
- separation between KEK version metadata and AAD identity;
- predictable handling of historical key versions during PITR restore.

`KeyContext` currently contains only tenant and purpose, while the target requires connection, principal, provider instance, and generation. The key contract must be resolved before moving the local provider.

AAD identity should bind at least:

- tenant;
- connection;
- principal kind and principal identifier;
- provider instance;
- purpose;
- generation.

Do not bind the KEK version into ciphertext AAD if rewrap is expected to replace only the wrapped DEK; preserve KEK version as envelope metadata and validate it independently.

#### Concurrency and races

The plan correctly recognizes refresh-lease `held`, duplicate callback, generation CAS, account pinning, and reconnect upsert races. These are one compound lifecycle, not independent unit-test concerns.

Required fault-injection cases include:

- provider rotation succeeds before the local CAS commit;
- local commit succeeds but the broker crashes before reply;
- lease expires during provider rotation;
- concurrent reconnect callbacks target the same account and connection;
- a stale generation retries after a newer write;
- two callbacks claim the same state;
- a callback claim succeeds but exchange fails;
- rewrap sees concurrent credential rotation.

The phase gates should contain one PostgreSQL integration suite that exercises these races together.

#### SSRF, redirect, and egress controls

The capability-adapter target is strong: exact normalized origin, HTTPS for non-loopback, userinfo rejection, and no redirects. The current connector still follows redirects in authenticated paths, so this must be fixed in the same phase that introduces raw token rehydration.

Apply matching controls to:

- broker OAuth token/account/revocation endpoints;
- Vault/OpenBao REST;
- KMS/secret-manager endpoints;
- provider callback validation;
- external-broker clients.

Exact origin pinning alone is not DNS rebinding protection. Egress must pin or validate resolved addresses where the threat model requires it and must never attach credentials after a redirect.

#### DoS and resource bounds

The plan bounds OAuth provider response bodies, pending consent rows, and general broker JSON to 64 KiB, but lacks:

- per-provider in-flight/upstream connection limits;
- broker exchange and admin operation concurrency limits;
- queue depth for KMS/Vault operations;
- callback and OAuth field length limits;
- maximum rows/batch size for idle sweep and offboarding;
- provider timeout and total attempt deadline;
- transaction lock and rewrap batch bounds;
- maximum startup KEK probe references;
- rate limits for every broker admin trigger.

#### Error, log, and audit redaction

Every public and internal route should use a central typed error mapper so:

- unknown, cross-tenant, cross-principal, and crypto-unavailable identifiers yield one status and payload;
- SQL/provider error details never cross the wire;
- granular reasons are available only to redacted audit;
- timing behavior is common-bounded;
- unknown failures are not silently discarded in a stable 500;
- audit intake failure prevents any claimed durable completion for mandatory event classes.

The audit plan must include OAuth consent start/claim/failure, broker exchange failure, reauth verification, list/revoke denial, sweep, offboarding partial state, and audit-system degradation—not only the seven named lifecycle events.

### Developer and operator usability audit

#### Local development

The optional Compose broker profile is useful, but it should include:

- a healthcheck and a deterministic "broker ready" check;
- internal DNS examples for Backstage and worker composition;
- a documented migration and role preflight;
- a one-command path for the optional profile;
- an example showing how seed `envVar` and `secretFile` references are supplied;
- failure diagnostics for missing peers, KMS config, and database grants;
- no accidentally published broker port or secret seed mount.

The seed template must remain non-secret and should never create a healthy listener that implies usable exchange when no provider is configured.

#### Backstage UI and API usability

The checklist covers listing, connecting, reconnecting, and disconnecting, but should specify:

- authenticated loading, empty, 429, unsupported-mode, and upstream-failure dstates;
- provider instance labels and a user-friendly account display;
- scope and last-used information without exposing raw account IDs by default;
- in-flight disabling and retry behavior;
- a disconnect confirmation and explicit revocation-pending state;
- accessible live-region announcements and error recovery;
- reconnect entry points from both Connected Accounts and `AWAITING_REAUTH`;
- external-broker unsupported-consent messaging.

Disconnect must not show a successful state until all required revocation and purge conditions have resolved.

#### Configuration clarity

The design needs a source-of-truth matrix:

| Surface | Owns |
|---|---|
| `app-config.yaml` | custody mode, base URL, public provider instance metadata, public OAuth config, external consent URL, post-connect policy, and Backstage/worker client selection |
| Broker environment / secret store | database role, OAuth `clientSecret`, KMS/KEK IDs, admin identity, seed references, and provider secret material |
| Worker composition | selected `TokenBroker` implementation and driver registration |
| External adapter package config | adapter-specific account/region/identity requirements, documented at its own package boundary |

Preserve a compatibility path for the current `aiCrewSuite.tokenBroker.connectionLookupUrl` and `internalServiceToken`; define precedence and a clear deprecation diagnostic. Do not make valid existing or new configurations fail strict Backstage schema validation.

#### Optional peer dependencies and external-broker extension ergonomics

Startup diagnostics should identify:

- selected custody mode and provider ID;
- selected external implementation;
- missing optional peer dependency and package name;
- protocol version mismatch;
- workload-identity assumptions;
- unsupported consent portal behavior;
- fallback prohibition and exact failure class.

Each external implementation should be independently installable and versioned. The core client package should not force installation of AWS, GCP, Azure, Vault, or other vendor SDKs.

### Regulated-compliance officer review

#### Key custody, HSM, and PITR

- The operator remains responsible for FIPS-capable HSM/KMS operation, key administration, key availability, geographic deployment, and recovery.
- Regulated mode must fail startup on `local-node`.
- Key health metadata must cover historical and active versions across the configured PITR horizon, including imminent deletion.
- A 35-day default is not compliance evidence; actual configured PITR retention and KMS deletion windows must agree.
- Old-key deletion safety must derive from actual last-reference and restore evidence, not only a default `now + retention` timestamp.

#### Break-glass and separation of duties

REQ-053 mandates cryptographically attributed dual control for break-glass actions. "Where dual control is configured" is a contradiction. Every admin route needs:

- individual initiator identity;
- distinct authenticated approver identity;
- fresh/revoked-state validation;
- ticket and reason;
- non-secret pre-mutation authorization record;
- fail-closed audit intake.

A shared static token is development-only.

#### Tamper-evident audit and principal hashing

ADR-008 requires append-only intake and protected WORM evidence with distinct acknowledgment states. The plan's reference to `RFC-007` is incorrect for audit retention and WORM semantics. Trace this work to ADR-008, RFC-004, and REQ-012 through REQ-013.

For non-PII attribution, define a canonical one-way keyed hash such as `HMAC-SHA-256(tenant-specific secret, canonical principalRef)`. Document key custody, salt/secret rotation, and the rotation identifier carried by audit. Do not put provider account IDs, emails, entity refs, ticket details, or raw operator identity into audit event payloads.

#### Least privilege, scope ceilings, and regional origin pinning

Frozen origin pinning and scope ceilings are strong least-privilege controls. The plan must be explicit that exact-origin pinning is not regional residency. For deployments that require sovereignty, add configuration for:

- approved issuer;
- cloud/account scope;
- region or residency ceiling;
- exact KMS/secret-manager endpoint;
- exact provider and account destination.

The platform should enforce configured ceilings, but the operator remains responsible for infrastructure region, DPA/BAA, and vendor deletion behavior.

#### Erasure, offboarding, and retention

REQ-054 requires explicit incomplete state when an erasure dependency remains unresolved. Best-effort upstream revocation followed by local deletion is not a complete offboard.

PITR/backups can retain deleted database rows. Documentation must distinguish:

- live custody-store deletion;
- provider grant revocation;
- access-token expiry;
- recoverable PITR copies;
- cryptographic erasure or key retirement;
- retained non-PII audit records.

Do not claim complete erasure where recoverable copies or upstream grants remain live.

#### Honest compliance positioning

The required claim is:

> Designed-For Regulated Deployments

Do not claim that the platform is SOC-2, HIPAA, or FINRA certified. The shared-responsibility matrix is useful, but every row must state whether the control is:

- currently implemented;
- planned;
- operator-required;
- dependent on the deployed hosting/KMS/governance environment.

Current READMEs and the KEK runbook should not present planned responses or routes as operational instructions.

## 2. Traceability check

| Contradiction or gap | Governing source | Required correction |
|---|---|---|
| Break-glass dual control is optional | REQ-053 | Require two distinct verified principals on every break-glass route; reject self, stale, and revoked approval. |
| Best-effort upstream revocation can still show success | REQ-642, REQ-054 | Add pending/incomplete states and never return a success-shaped disconnect or offboard when required dependencies remain unresolved. |
| Vendor SDKs are placed in `token-broker-client`/`token-broker-runtime` | ADR-015, ADR-021 | Keep fixed ports in core; ship cloud/Vault/HSM implementations in optional infrastructure packages and wire through extension points. |
| `@ai-crew-suite/storage-postgres/broker` is removed | ADR-022 | Preserve the broker entrypoint or amend/supersede ADR-022. ADR-026 does not explicitly remove this decision. |
| `ephemeral` differs from `ephemeral-interactive` | ADR-015 and current workflow contract | Preserve `ephemeral-interactive`, or deliberately amend the governing type and all ADR/requirement references. |
| Callback sets `exchanging` while broker verification expects `pending` | ADR-027 | Add an explicit accepted state machine and callback-exchange lease; do not independently invent a status invisible to the broker contract. |
| WORM deferral cites `RFC-007` | ADR-008, RFC-004, REQ-012/013 | Trace to the audit pipeline and its actual governing implementation. RFC-007 is not the audit RFC. |
| Phase 6 verifies adapters before Phase 8 implements them | ADR-026 | Build the conformance harness first, implement each adapter, and then run the harness. |
| RFC-401 is treated as settled | RFC-401 open questions | Promote it or leave corresponding implementation items behind explicit launch decisions for signatures, registry, template upgrades, sandboxing, origin composition, and replica proof. |
| TypeScript references include consumers forbidden from importing broker packages | §4.6 Phase 2/3 | Add project references only for actual dependency edges; do not reference packages forbidden by boundary rules. |
| README/runbook claims planned behavior as operational | REQ-020 | Mark current/planned/operator-required status and verify the posture via release-gate scanning. |

### Clean mappings

- ADR-024 maps to REQ-431 and REQ-433 plus REQ-008/009.
- ADR-025 maps to REQ-430 and REQ-435 plus provider-instance validation.
- ADR-026 maps to REQ-436 and external-broker deployment isolation.
- ADR-027 maps to REQ-432 and REQ-642.
- DF-32 correctly defers only the CLI admin command group, not the internal admin API or its launch controls.
- The plan correctly preserves ADR-024's short-lived in-worker token rather than inventing an opaque lease/proxy protocol.

## 3. Architecture and design quality assessment

### Target package cohesion

The planned responsibilities are broadly correct:

- `token-broker-client`: public wire/protocol, transport validation, safe authorization construction, and external-broker ports.
- `token-broker-runtime`: engine, refresh coordination, provider registry, custody orchestration, and fixed storage/KMS/audit ports.
- `token-broker-providers`: stateless OAuth2 exchange and dialect conformance.
- `apps/token-broker`: Express transport, workload/admin auth, PostgreSQL composition, process lifecycle, migrations, and deployment entrypoint.
- `capability-adapter`: gateway policy and the only trusted thin HTTP consumer of a `SecretEnvelope`.
- `plugins/platform-backend` and `plugins/platform`: browser consent and self-service connection UX without custody.
- `apps/execution-worker`: driver execution and one-attempt `TokenBroker` injection.

### Coupling and simplification issues

1. **Rename the runtime composition helper.** `createTokenBrokerApp` in a package that cannot import Express and that is wrapped by an app with the same responsibility is confusing. Prefer `createBrokerRuntime(...)`; the app exports `createTokenBrokerHttpApp(...)`.
   
2. **Split transport and management clients.** `ConnectionLookupClient` should not also own self-service list and revoke UI operations. Use:
   
   - `ConnectionBindingClient` for run admission;
   - `ConnectionManagementClient` for list/revoke;
   - `OAuthCallbackExchangeClient` for the private callback handoff.
   
3. **Keep SDK-bearing implementations outside core.** Core packages should export ports only. Installable `token-broker-kms-*` or `token-broker-external-*` packages should implement vendor integration and be selected at composition roots.
   
4. **Separate public provider config from broker config.** `OAuth2AuthorizationBuilder` must accept only public `clientId`, endpoint, issuer, scopes, redirect URI, PKCE, and dialect fields. It must be structurally incapable of receiving `clientSecret`, KMS config, or Vault paths.
   
5. **Define wire and in-memory DTOs separately.** `TokenBrokerWireLease` is JSON-only; `CredentialLease` is in-memory. Rehydration is the only conversion point.
   
6. **Keep broker-private contracts out of `workflow-core` where practical.** `CredentialStore`, encrypted records, KMS custody details, provider grant types, and callback custody types belong in `token-broker-runtime`. `workflow-core` should retain only consumer contracts: `TokenBroker`, `CredentialIntent`, `CredentialLease`, and `SecretEnvelope`.
   
7. **Resolve persistence ownership before moving files.** If `PostgresCredentialStore` moves into the app, amend ADR-022. If it stays in storage-postgres, preserve the broker-only export while moving broker-only migrations as ADR-026 requires.
   
8. **Avoid circularity.** The intended graph is:
   
   ```text
   workflow-core
     -> token-broker-client
     -> token-broker-runtime
     <- token-broker-providers
   
   apps/token-broker -> runtime + providers + client (shared public types only)
   capability-adapter -> client + workflow-core
   platform-backend  -> client + workflow-core
   execution-worker  -> client + workflow-core
   ```
   
   More precisely, providers depend on runtime; runtime never depends on providers, client, or the app.
   
9. **Give external brokers a real bundle/conformance seam.** A single `TokenBroker.acquire` override is insufficient when lookup, reauth, list, revoke, callback, and consent operations have different supported behavior. Define versioned capability-specific ports and a conformance harness that proves parity or explicit unsupported responses.

### Circular-dependency and dependency-graph risks

- `token-broker-providers` must depend on runtime contracts, never vice versa.
- `token-broker-runtime` must not import app transport, PostgreSQL, capability adapter, Backstage, or worker code.
- `token-broker-client` must not import KMS custody, runtime, provider implementation, `pg`, or app routes.
- `apps/token-broker` may compose all broker-side packages and owns the dependency-injection graph.
- `capability-adapter`, `platform-backend`, and `execution-worker` must not reference runtime/provider packages directly.
- TypeScript project references should represent actual dependency edges, not merely architecture ownership.

## 4. Finer-grained 12-phase migration plan

The proposed partition contains all **126** checklist entries in §4.6 exactly once. Each number in the final column is the starting line of a current checklist bullet.

| New phase | Blast radius | Entry prerequisite | Deliverables | Verification gate | §4.6 anchors preserved 1:1 |
|---|---|---|---|---|---|
| **P0 — Contracts, fixtures, boundary gates** | lint/architecture config + one design document | Accepted/cleared traceability decisions | Final wire DTOs; privileged SecretEnvelope primitive; route ownership; custody-mode enum; package/export rules; golden fixtures; RFC-401 disposition | `yarn lint`, `yarn depcruise`, negative import fixtures | `988,991,994,997,999,1001,1003,1006,1094` |
| **P1 — Extract safe client package** | `token-broker-client` plus temporary compatibility exports | P0 wire and protocol decisions | Package registration; lookup/list/revoke/reauth/callback clients; URL/DTO/timeout validation; public OAuth builder/config; extension ports | workspace typecheck; focused client Vitest; no `pg`/runtime/provider/app dependency | `1011,1012,1019,1033,1034,1039,1048,1050,1053,1073,1079` |
| **P2 — Worker acquisition and egress integration** | `capability-adapter` + `apps/execution-worker` | P1 client passes conformance fixtures | Inject `TokenBroker` into gateway; hydrate leases; HTTP-only attach; userinfo/origin/port/redirect negatives; redaction; startup wiring test | focused Vitest for both packages; dependency-cruiser negative edge | `1022,1081,1091` |
| **P3 — Runtime engine and frozen registry** | `token-broker-runtime` | P0 contracts; P1 wire types | `BrokerCredentialProvider`; engine move; registry/scope ceilings; refresh fencing/rotation; status transitions; deterministic skew; runtime factory | runtime typecheck plus injected-clock/CAS/failure-mapping Vitest | `1099,1106,1109,1110,1118,1119,1124,1133,1135,1138,1149,1154,1170,1175` |
| **P4 — KMS/AAD conformance** | `token-broker-runtime` + broker health wiring | Canonical envelope/AAD schema from P0 | Five KMS ports/implementations or optional packages; KEK allowlist; complete AAD; health/deprecation probe; tamper/replay tests | key-provider Vitest matrix; no network in unit suite; broker startup test | `1188,1438,1455,1491` |
| **P5 — Stateless OAuth2 provider package** | `token-broker-providers` | P3 provider lifecycle; P0 public config | Generic OAuth2 provider; four presets; GitHub/Atlassian conformance; scope/account identity checks; bounded streaming responses; no DB/KMS | provider typecheck plus shared/dialect conformance Vitest | `1212,1215,1223,1225,1234,1252,1255,1256,1259,1263` |
| **P6 — Custody storage, schema, and migrations** | `storage-postgres` + `apps/token-broker` | P0 persistence ownership decision; canonical envelope schema | Store move/entrypoint resolution; atomic upsert/CAS; constraints; custody migration split; consent hash/RLS migration; account/cross-tenant SQL tests | focused fresh-database migration test plus SQL/RLS Vitest and architecture lint | `1294,1339,1346,1355,1364,1412,1426,1571,1759,1767` |
| **P7 — Broker credential and connection routes** | `apps/token-broker` | P3 engine, P4 key ports, P5 providers, P6 store/migrations | Runtime/app factory wrapper; exchange, lookup, list, revoke, callback exchange; non-enumerating mapper; expiry-skew config; account-identity enforcement | broker route integration suite; crypto fault-injection suite; typecheck | `1129,1182,1297,1304,1316,1332,1738,1743,1751` |
| **P8 — Broker administration and regulated lifecycle** | `apps/token-broker` | P7 routes; P0 admin protocol/audit semantics | Individual and dual control; scope enforcement; rewrap; service seeding; offboarding/sweep partial states; lifecycle events; custody-mode validation | broker admin/lifecycle Vitest, deterministic fault injection, regulated config tests | `1268,1283,1289,1440,1465,1483,1499,1521,1547,1553,1556` |
| **P9 — Backstage connected accounts and OAuth flow** | `plugins/platform-backend` + `plugins/platform` | P1 clients, P6 consent schema, P7/P8 broker routes | Config migration/schema; list/disconnect backend routes; start/callback state flow; rate/cap/headers; mix-up replay negatives; connect/reconnect UI and all UI states | backend route/config Vitest plus frontend React/axe tests and strict config startup fixture | `1059,1580,1592,1603,1615,1617,1629,1637,1642,1649,1663,1674,1691,1704,1709,1724,1781,1786,1793,1795,1798,1805` |
| **P10 — External-broker conformance and adapters** | `token-broker-client` + one optional adapter package at a time | P0 external contract; P1 seams; P9 unsupported consent behavior | Fake harness first; OIDC, Vault/OpenBao, AWS/GCP/Azure adapters; omission of broker/DDL; optional-peer diagnostics; extension-point overrides | hermetic conformance suite against fake and each mocked adapter; deployment-isolation test | `1813,1817,1819,1821,1824,1892,1907,1910,1914,1916` |
| **P11 — Local packaging, cleanup, runbooks, release assurance** | `apps/token-broker` + affected legacy package(s)/root config | P1–P10 stable and green | Docker/Compose; local seed/readiness UX; remove legacy surfaces/exports; current/planned docs; KEK/PITR/offboard runbooks; shared responsibility; posture lint | focused/full typecheck, lint, dependency-cruiser, migration/route tests, and `git diff --check` | `1383,1394,1562,1564,1566,1829,1830,1832,1833,1839,1861,1868,1887` |

### Entry and exit rule

No phase begins until:

1. its prerequisite gate is green;
2. package dependency edges are represented in root TypeScript and dependency configuration; and
3. all new routes/configuration fail closed before readiness.

No phase exits until its listed focused gate passes without skipping a negative fixture or marking an expected failure as a success.

### Existing phase split mapping

| Existing phase | Proposed new phase(s) |
|---|---|
| Phase 0 | P0 |
| Phase 1 | P0, P1, P2, P9 |
| Phase 2 | P3, P4, P7 |
| Phase 3 | P5 |
| Phase 4 | P4, P6, P7, P8, P11 |
| Phase 5 | P6, P7, P9 |
| Phase 6 | P10 |
| Phase 7 | P11 |
| Phase 8 | P10 |

## 5. Strong controls already present

The analysis and current repository retain several important foundations:

- tenant RLS and asymmetric broker-only custody access;
- frozen provider-instance and exact destination binding;
- short-lived rather than long-lived credentials in worker calls;
- private-address blocking and bounded response behavior in the current
  governed HTTP connector;
- server-side run binding and reauthentication verification;
- append-only audit infrastructure and an existing outbox direction;
- subprocess secret isolation;
- explicit scope/account/generation/concurrency concerns;
- a clear separation between Backstage control-plane identity and broker credential custody.

## 6. Go/no-go recommendation

**Do not begin the mechanical file moves yet.**

First complete P0, especially:

1. the SecretEnvelope token-release primitive;
2. the OAuth claim state machine;
3. break-glass dual-control and audit ordering;
4. upstream-revocation pending/incomplete semantics;
5. the ADR-022 persistence decision;
6. vendor SDK package placement; and
7. the RFC-401 open-question disposition.

After these are closed, the package split is maintainable and defensible. Without them, the refactor will formalize unresolved security semantics and create a larger architecture than the current code can safely support.
