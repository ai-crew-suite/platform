# Phase P2 Implementation Plan: Wire Worker Acquisition and Egress Isolation

## 1. Purpose

This document is the standalone implementation specification for
**Phase P2: Wire Worker Acquisition and Egress Isolation** from
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

P2 consumes the P0/P1 client contracts, wires credential acquisition into
`CapabilityGateway`, and makes the `@ai-crew-suite/capability-adapter` HTTP
egress boundary the only trusted place that unwraps a `SecretEnvelope`. The
phase also connects broker `access_lost` and `denied` results to the worker's
canonical `AWAITING_REAUTH` and structured-denial behavior.

P2 implements the applicable controls from:

- `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md`
- `docs/requirements/04-tool-and-capability-registry.md`:
  - `REQ-431: Egress SecretEnvelope Isolation and Redirect Prohibition`
  - `REQ-433: Monotonic Credential Generation and Non-Enumerating Denial`
- `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`
- `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`, `### Phase P2`

P2 does not implement broker custody, refresh rotation, generation-fencing
storage, provider implementations, OAuth routes, or the P3 `TokenBrokerEngine`
move. It consumes a `CredentialLease`; it does not inspect or construct wire
leases at the gateway.

## 2. Scope and non-goals

### 2.1 In scope

1. Resolve one effective `TokenBroker` from:
   - `WorkerRuntimePorts.tokenBroker`;
   - `ExternalBrokerBundleV1.acquire`;
   - or the default `HttpTokenBrokerClient` constructed by
     `apps/execution-worker/src/start.ts`.
2. Pass that effective broker into `CapabilityGateway` before worker pollers
   start.
3. Build a valid `CredentialIntent` from a capability invocation and acquire a
   fresh `CredentialLease` for each actual HTTP operation dispatch attempt.
4. Keep `SecretEnvelope` out of Temporal workflow input/output, checkpoints,
   logs, generic driver arguments, subprocess environments, CLI arguments, and
   driver return values.
5. Map these `access_lost` reasons to the canonical `AWAITING_REAUTH` suspension
   envelope:
   - `refresh_rejected`
   - `grant_revoked`
   - `consent_expired`
   - `provider_account_mismatch`
6. Map these `denied` reasons to one typed, non-enumerating capability denial
   shape:
   - `connection_unavailable`
   - `tenant_mismatch`
   - `binding_mismatch`
   - `standing_not_permitted`
   - `destination_not_bound`
7. Add `fetchWithEnvelope(...)` as the sole trusted authenticated HTTP wrapper
   in `@ai-crew-suite/capability-adapter`.
8. Enforce exact origin, HTTPS, URL userinfo, redirect, DNS/IP, expiration,
   and operation-attempt controls around authenticated HTTP.
9. Add P2 runtime, type-level, integration, and boundary tests using **zero
   `any` and zero type assertions (`as`)** in new or modified P2 tests.
10. Add exact ESLint/dependency-cruiser/DAG constraints needed to prevent a
    second `consumeSecretEnvelope(...)` call site.

### 2.2 Explicitly out of scope

- Implementing persisted credential generation, CAS, refresh, or revocation.
  Those remain P3/P5/P6 responsibilities under `REQ-433`.
- Moving `TokenBrokerEngine` or broker-private contracts to
  `@ai-crew-suite/token-broker-runtime`.
- Implementing opaque leases, an outbound egress proxy, or broker-mediated
  subprocess execution.
- Passing authenticated leases to SDKs, third-party plugin code, or
  subprocesses.
- Adding new public broker routes.
- Removing P0/P1 compatibility exports.
- Changing the P0 wire DTO or bypassing `rehydrateCredentialLease(...)`.
- Replacing the local worker startup's existing P1 reauthentication wiring.

## 3. Live P0/P1 baseline

### 3.1 `packages/workflow-core/src/governance/broker-contracts.ts`

The live intent contract is:

```ts
interface CredentialIntent {
  readonly runId: string;
  readonly operationKey: string;
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly capabilityId: string;
  readonly standing: StandingMode;
  readonly connectionId?: string;
  readonly providerAccountId?: string;
  readonly destination: {
    readonly providerInstanceId: string;
    readonly origin: string;
  };
  readonly requiredPermissions: readonly string[];
  readonly allowedOrigins?: readonly string[];
}
```

The live broker port and runtime result are:

```ts
interface TokenBroker {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

type CredentialLease =
  | {
      readonly status: 'granted';
      readonly credential: SecretEnvelope;
      readonly expiresAt: Date;
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
      readonly connectionId: string;
    }
  | {
      readonly status: 'denied';
      readonly reason:
        | 'tenant_mismatch'
        | 'binding_mismatch'
        | 'standing_not_permitted'
        | 'destination_not_bound'
        | 'connection_unavailable';
    };
```

The live `AccessLossReason` contains:

- `expired_no_refresh`
- `refresh_rejected`
- `upstream_revoked`
- `scopes_downgraded`
- `insufficient_permission`
- `user_disconnected`
- `admin_revoked`
- `security_revoked`

It does not yet contain all four P2 reason spellings required by this plan:

- `grant_revoked`
- `consent_expired`
- `provider_account_mismatch`

The live envelope and privileged consumer surfaces are:

```ts
interface SecretEnvelope {
  readonly referenceId: string;
  readonly boundOrigin: string;
  readonly expiresAt: Date;
  toJSON(): {
    readonly referenceId: string;
    readonly boundOrigin: string;
    readonly expiresAt: string;
    readonly redacted: true;
  };
  toString(): string;
}

interface SecretEnvelopeSecretProjection {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
}

function consumeSecretEnvelope<T>(
  envelope: SecretEnvelope,
  destinationOrigin: string,
  consumer: (secret: SecretEnvelopeSecretProjection) => T,
): T;
```

`SecretEnvelopeSecret` is retained in the module-private `WeakMap`
`secretEnvelopeSecrets`. The envelope is already redacted by `toJSON`,
`toString`, and `util.inspect.custom`; P2 shall reuse this carrier and shall
not move or duplicate it.

`validateCredentialIntent(...)` and `assertValidCredentialIntent(...)` already
validate intent shape and destination/allowlist consistency. Reuse them rather
than adding a parallel validator in `CapabilityGateway`.

### 3.2 `packages/token-broker-client/src/index.ts`

The live root exports include:

- `consumeSecretEnvelope`
- `CredentialIntent`
- `CredentialLease`
- `SecretEnvelope`
- `TokenBroker`
- `ExternalBrokerBundleV1`
- `HttpTokenBrokerClient`
- `rehydrateCredentialLease`

`ExternalBrokerBundleV1` is defined in
`packages/token-broker-client/src/contracts.ts` as:

```ts
interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}
```

`HttpTokenBrokerClient` is defined in
`packages/token-broker-client/src/http-token-broker-client.ts` with:

```ts
class HttpTokenBrokerClient implements TokenBroker, ExternalSecretResolver {
  constructor(config: TokenBrokerClientConfig);
  acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
  resolve(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
```

`acquire(...)` uses:

- `POST /internal/v1/tokens/exchange`;
- the P1 `HardenedHttpClient`;
- `rehydrateCredentialLease(...)` for granted wire leases;
- `404`/`connection_unavailable` for denial;
- `409`/`access_lost` for access loss.

P2 shall not import or parse `TokenBrokerWireLease` in the worker or capability
adapter.

### 3.3 `packages/capability-adapter/src/index.ts`

There is currently **no** `packages/capability-adapter/src/gateway.ts`.
`CapabilityGateway` is implemented directly in
`packages/capability-adapter/src/index.ts`.

The relevant live signatures are:

```ts
interface CapabilityGatewayOptions {
  readonly centralPolicy: CapabilityPolicyLayer;
  readonly narrowingPolicies?: readonly CapabilityPolicyLayer[];
  readonly isKilled: (
    tenantRef: TenantRef,
    capabilityId: string,
  ) => Promise<boolean>;
  readonly resolveOrigin?: (
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ) => string;
  // baseline, approval, TTL, ledger, and clock options omitted here
}

type CapabilityInvoker = (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
) => Promise<unknown>;

class CapabilityGateway {
  constructor(
    registry: CapabilityRegistry,
    runStore: RunStore & Partial<RunBindingStore>,
    invoker: CapabilityInvoker,
    options?: CapabilityGatewayOptions,
  );

  stage(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<StagedCapabilityPreview>;

  invoke(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<CapabilityReceipt>;

  commit(stage: StagedCapabilityPreview): Promise<CapabilityReceipt>;
}
```

`dispatch(...)` invokes the opaque `CapabilityInvoker` and discards its return
value in the receipt. That is a useful P2 property: an HTTP driver cannot return
a `SecretEnvelope` through a `CapabilityReceipt`.

P2 shall edit the existing `index.ts` implementation unless a separate P2
change chooses to extract it. Do not create `gateway.ts` solely to satisfy a
stale path reference; any extraction must preserve all public exports and
would add unrelated churn.

### 3.4 `packages/capability-adapter/src/safe-execution.ts`

The live package exports:

```ts
interface GovernedHttpRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly credentialOrigin?: string;
  readonly signal: AbortSignal;
}

interface GovernedHttpConnectorOptions {
  readonly allowedOrigins: readonly string[];
  readonly strictRedact: (body: string) => string;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
}

class GovernedHttpConnector {
  request(input: GovernedHttpRequest): Promise<GovernedHttpResponse>;
}
```

The connector currently:

- uses `node:https`;
- validates canonical HTTPS origins;
- resolves all DNS records and rejects an already broad private-address set;
- supplies a socket-level pinned `lookup`;
- follows 301/302/303/307/308 responses in a loop;
- strips sensitive headers only for a cross-origin redirect;
- allows same-origin redirect re-use of `Authorization`.

The last behavior is prohibited by `REQ-431` and P2. Same-origin redirects must
fail; no redirect retry or header forwarding is permitted.

The same file also defines `SafeProcessGroupRunner.run(request)` with a
five-entry allowlist for caller-provided environment variables:

```ts
PATH, LANG, LC_ALL, TMPDIR
```

The runner closes stdin, redacts captured stdout/stderr before returning or
writing an artifact, and rejects unknown environment variable names. P2 must
preserve those controls and add explicit proofs that an envelope/token cannot
reach process args or environment.

### 3.5 `apps/execution-worker/src/main.ts`

The live composition contracts include:

```ts
interface WorkerRuntimePorts {
  readonly inferenceReadiness?: InferenceReadinessProbe;
  readonly reauthVerification?: ReauthVerificationService;
  readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
  // unrelated worker ports
}

function validateWorkerTokenBroker(
  value: TokenBroker | ExternalBrokerBundleV1 | undefined,
): void;

function resolveWorkerBrokerBinding(
  value: TokenBroker | ExternalBrokerBundleV1 | undefined,
);

function mergeWorkerRuntimePorts(
  factoryTokenBroker: TokenBroker | ExternalBrokerBundleV1 | undefined,
  ports: WorkerRuntimePorts,
): WorkerRuntimePorts;

function startExecutionWorker(
  rawConfig: WorkerRuntimeConfig,
  ports: WorkerRuntimePorts = {},
): Promise<{
  readonly worker: Worker;
  readonly workers: readonly Worker[];
  readonly health: WorkerHealth;
}>;

function createExecutionWorker(options: {
  readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
}): (
  rawConfig: WorkerRuntimeConfig,
  ports?: WorkerRuntimePorts,
) => ReturnType<typeof startExecutionWorker>;
```

`validateWorkerTokenBroker(...)` already validates:

- direct brokers have `acquire(...)`;
- bundles have `protocolVersion: 1`, `acquire.acquire(...)`, and
  `acquire.resolve(...)`.

`startExecutionWorker(...)` currently uses the bundle's `binding` only for
reauth verification. It does **not** resolve `bundle.acquire` for capability
execution.

`createWorkerActivities(...)` constructs a `stepAdapter`, but ordinary
`kind: 'capability'` work currently falls through to
`AgentContext.capability.dispatch(...)`; there is no gateway/broker binding.

### 3.6 `apps/execution-worker/src/start.ts`

The local bootstrap currently:

- constructs `tokenBrokerVerificationUrl` from `TOKEN_BROKER_PORT`;
- requires `TOKEN_BROKER_INTERNAL_SERVICE_TOKEN`;
- calls `startExecutionWorker(...)` directly;
- does not construct `HttpTokenBrokerClient`;
- does not provide `tokenBroker` in the second argument.

The P2 local bootstrap must construct the client with the broker origin, not
the full verification route:

```ts
new HttpTokenBrokerClient({
  baseUrl: `http://127.0.0.1:${brokerPort}`,
  internalServiceToken,
  allowInsecureHttpInDev: true,
});
```

### 3.7 Package and architecture baseline

- `packages/capability-adapter/package.json` already depends on both
  `@ai-crew-suite/token-broker-client` and
  `@ai-crew-suite/workflow-core`.
- `apps/execution-worker/package.json` depends on
  `@ai-crew-suite/token-broker-client` but not yet on
  `@ai-crew-suite/capability-adapter`.
- `apps/execution-worker/tsconfig.json` already has a project reference to
  `packages/capability-adapter`.
- `eslint.config.mjs` allows test files in `worker-tests` to import the
  capability adapter, but production `worker-root` currently allows neither
  the capability adapter nor `token-broker-client`.
- `.dependency-cruiser.cjs`:
  - contains `token-broker-client-dag`;
  - contains `capability-adapter-no-broker-private`;
  - allows the capability adapter to consume the client;
  - does not yet enforce the privileged envelope-consumer boundary.
- Root `package.json` already exposes the required aggregate commands:
  - `typecheck`
  - `test:unit`
  - `lint`
  - `depcruise`

## 4. Authoritative P2 API and behavior

### 4.1 Effective worker broker resolution

Add this exact public helper in
`apps/execution-worker/src/main.ts`:

```ts
export function resolveWorkerTokenBroker(
  value: TokenBroker | ExternalBrokerBundleV1 | undefined,
): TokenBroker | undefined;
```

Behavior:

1. Call `validateWorkerTokenBroker(value)`.
2. Return `undefined` when unconfigured.
3. Return `value.acquire` for `ExternalBrokerBundleV1`.
4. Return the object itself for a direct `TokenBroker`.
5. Never expose `.resolve(...)` to the capability path; capability acquisition
   is always spelled `acquire(...)`.

Keep `resolveWorkerBrokerBinding(...)` for reauthentication binding. The two
helpers have deliberately different purposes.

### 4.2 Capability driver distinction and envelope isolation

P2 needs an explicit execution-kind discriminator because the existing
`CapabilityDescriptor` has no `kind` field. Do not infer authentication from
the presence of a URL or from an arbitrary argument property.

Add these adapter-local types in
`packages/capability-adapter/src/index.ts`:

```ts
export type CapabilityDriverKind = 'http' | 'subprocess' | 'in-process';

export type AuthenticatedHttpCapabilityInvoker = (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
  context: {
    readonly origin: string;
    readonly credential: SecretEnvelope;
    readonly signal: AbortSignal;
  },
) => Promise<unknown>;
```

Extend `CapabilityGatewayOptions` with injected, boot-time ports:

```ts
readonly tokenBroker?: TokenBroker;
readonly resolveDriverKind?: (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
) => CapabilityDriverKind;
readonly resolveCredentialIntent?: (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
  destinationOrigin: string,
) => CredentialIntent;
readonly authenticatedHttpInvoker?: AuthenticatedHttpCapabilityInvoker;
readonly operationAbortSignal?: (
  intent: CapabilityInvocationIntent,
) => AbortSignal;
```

Defaults and failure behavior:

- Existing non-credential capabilities preserve the current
  `CapabilityInvoker`.
- `resolveDriverKind(...)` defaults to `'in-process'`, so no existing caller can
  accidentally become authenticated HTTP.
- Every operation explicitly identified as `'http'` must provide
  `authenticatedHttpInvoker`, `resolveCredentialIntent`, and `tokenBroker`.
- If a `CredentialIntent` is resolved for a non-HTTP kind, fail before
  acquisition with a stable error.
- Subprocess and in-process execution never receive a fourth argument, an
  envelope, a lease, or token material.

This is intentionally local to the adapter in P2. Do not broaden the public
workflow-core `CapabilityDescriptor` merely to carry a worker implementation
detail during P2.

### 4.3 Per-attempt acquisition order

Inside `CapabilityGateway.dispatch(...)`, preserve the current:

1. policy authorization;
2. operation identity and durable deduplication;
3. committed/uncertain effect checks;
4. in-flight coalescing;
5. effect-ledger `pending` settlement for writes.

Do not acquire at `stage(...)`, while constructing a preview, while reading a
baseline, or while checking an already-committed receipt.

For a real, newly dispatched HTTP attempt:

1. Resolve driver kind from frozen boot-time configuration.
2. Resolve the normalized destination origin.
3. Call `assertValidCredentialIntent(...)` using exact bound options:

   ```ts
   assertValidCredentialIntent(credentialIntent, {
     boundOrigin: destinationOrigin,
   });
   ```

4. Require:
   - `credentialIntent.capabilityId === descriptor.capabilityId`;
   - `credentialIntent.tenantRef === intent.tenantRef`;
   - `credentialIntent.principal` equals `intent.principal`;
   - `credentialIntent.standing` is the normalized invocation standing;
   - `credentialIntent.runId === intent.runId`;
   - `credentialIntent.operationKey === intent.operationKey`;
   - `credentialIntent.attempt === intent.attempt`;
   - `credentialIntent.destination.origin === destinationOrigin`;
   - `descriptor.allowedOrigins` contains that exact origin;
   - `credentialIntent.allowedOrigins`, when present, contains that exact
     origin and is no broader than the descriptor allowlist.
5. Call `tokenBroker.acquire(credentialIntent, operationSignal)` exactly once
   for that dispatch attempt.
6. Handle the lease discriminant before invoking any driver.
7. For `granted`, verify:
   - `lease.credential.boundOrigin === destinationOrigin`;
   - `lease.credential.expiresAt.getTime() === lease.expiresAt.getTime()`;
   - both dates remain valid and unexpired immediately before dispatch.
8. Pass only the envelope and operation metadata to the dedicated
   `AuthenticatedHttpCapabilityInvoker`.
9. Do not retain the envelope in `staged`, `committed`, `inFlight`, the effect
   ledger, the invocation intent, or the receipt.
10. Release local references when the attempt completes. The envelope remains
    only in worker memory; no public P2 API can serialize it into the raw
    token.

When an ordinary retry reaches `dispatch(...)` after a prior failed attempt,
the broker call occurs again. Never cache a granted lease by run ID, operation
key, connection ID, provider instance, or request payload.

Concurrent calls with the same existing operation identity may continue to
share the current `inFlight` promise; they are one actual external attempt, not
two dispatch attempts. This preserves the current idempotency semantics.

### 4.4 Access-loss and denial translation

Add adapter-owned errors in
`packages/capability-adapter/src/index.ts`:

```ts
export type CapabilityCredentialDenialReason =
  | 'connection_unavailable'
  | 'tenant_mismatch'
  | 'binding_mismatch'
  | 'standing_not_permitted'
  | 'destination_not_bound';

export class CapabilityCredentialDeniedError extends Error {
  readonly code: 'CAPABILITY_CREDENTIAL_DENIED';
  readonly reason: CapabilityCredentialDenialReason;
}
```

Translation rules:

- Every `CredentialLease` with `status: 'access_lost'` becomes
  `new PlatformError('AWAITING_REAUTH')`.
- P2 must recognize all of:
  - `refresh_rejected`
  - `grant_revoked`
  - `consent_expired`
  - `provider_account_mismatch`
- Existing P1/P3 compatibility reasons may continue to map to
  `AWAITING_REAUTH`, but P2 must not expand the outward error into raw
  broker/provider details.
- Every allowed `status: 'denied'` result becomes a
  `CapabilityCredentialDeniedError` carrying only the closed denial reason.
- Unknown lease discriminants or future reason strings fail closed as
  `TOKEN_BROKER_PROTOCOL_MISMATCH`; never coerce them to access loss or grant.
- A gateway denial must happen before `authenticatedHttpInvoker` is called.
- No access token, wire lease, URL, header, provider error, stack, or cause
  enters either outward error.

The worker's capability Activity adapter must catch:

- `PlatformError('AWAITING_REAUTH')` and return
  `toNodeErrorEnvelope(error, { stepId, attempt })`;
- `CapabilityCredentialDeniedError` and return a sanitized
  `NodeErrorEnvelope` with the canonical `POLICY_DENIED` disposition and only a
  safe reason parameter.

Other operational errors must be normalized through the existing
`RedactionEngine`/`PlatformError` boundary. They must not be serialized by
joining `Error.message`, `cause`, `RequestInit`, or broker response bodies.

Do not throw an `AWAITING_REAUTH` `ApplicationFailure` from the capability
adapter; the Temporal interpreter recognizes a returned
`NodeErrorEnvelope` with `code: 'AWAITING_REAUTH'` and
`disposition: 'suspend'`.

### 4.5 `fetchWithEnvelope(...)`

Export this public type and function from
`@ai-crew-suite/capability-adapter` via the existing
`export * from './safe-execution.js'` in `src/index.ts`:

```ts
export interface EnvelopeFetchInput<T> {
  readonly url: string;
  readonly init: RequestInit;
  readonly decode: (response: Response) => Promise<T>;
}

export function fetchWithEnvelope<T>(
  envelope: SecretEnvelope,
  input: EnvelopeFetchInput<T>,
): Promise<T>;
```

The added `decode` callback is the type-safe response boundary; it prevents a
type assertion or a transport-level `json(): Promise<any>` escape. Production
decoders must validate their output before returning it.

Security and ordering invariants:

1. Parse `input.url` with `new URL(...)`.
2. Reject parse failures, all URL userinfo, and a literal `@` in the parsed
   authority component before DNS resolution or token access.
3. Canonically normalize the URL; compare `url.origin` to
   `envelope.boundOrigin` by exact string equality.
4. Require the URL's protocol/origin to match the validated intent origin and
   the descriptor's `allowedOrigins`; the gateway performs those earlier
   checks, and `fetchWithEnvelope` repeats the security-critical envelope
   origin check immediately before attach.
5. Require `https:` except an exact loopback origin explicitly admitted by an
   operator-owned private-endpoint allowlist.
6. Reject caller-supplied `authorization`, `proxy-authorization`, or
   `cookie` headers, case-insensitively. Callers cannot smuggle their own
   credential through the wrapper.
7. Force `redirect: 'error'`, ignoring/rejecting a caller request for another
   redirect mode.
8. Resolve and validate all IP addresses through the pinned lookup policy.
9. Only after all metadata and DNS checks pass, call:

   ```ts
   consumeSecretEnvelope(
     envelope,
     requestUrl.origin,
     projection => constructAuthorizationHeader(projection),
   );
   ```

10. Construct:

    ```http
    Authorization: <tokenType> <accessToken>
    ```

    synchronously inside that callback and immediately create the bound
    outbound request.
11. Do not return the projection, token, header object, raw `Response` text,
    `RequestInit`, `URL`, or an `Error` containing any of those values.
12. In `finally`, remove the `Authorization` header from mutable local header
    state. This is defense in depth; the wrapper must still remain the only
    production owner of the attached secret.
13. Sanitize response and transport errors to stable codes before throwing:

    - `EGRESS_INVALID_URL`
    - `EGRESS_DESTINATION_NOT_ALLOWED`
    - `EGRESS_USERINFO_NOT_ALLOWED`
    - `EGRESS_REDIRECT_BLOCKED`
    - `EGRESS_PRIVATE_ADDRESS_BLOCKED`
    - `EGRESS_REQUEST_FAILED`
    - `EGRESS_RESPONSE_TOO_LARGE`
    - `EGRESS_RESPONSE_DECODE_FAILED`

### 4.6 Authenticated HTTP egress policy

Refactor `GovernedHttpConnector` into the trusted transport implementation used
by `fetchWithEnvelope`. The public connector may remain available for governed
non-envelope HTTP, but it must share the same policy engine.

Extend `GovernedHttpConnectorOptions` with:

```ts
readonly permittedPrivateOrigins?: readonly string[];
readonly lookup?: typeof lookup;
```

`lookup` is a test seam. Production defaults to `node:dns/promises.lookup`.
`permittedPrivateOrigins` is exact, boot-time operator configuration. It is not
derived from capability arguments, workflow state, a request host, or
`NODE_ENV`.

Private endpoint behavior:

- The destination origin must be present in `allowedOrigins`.
- Public DNS/IP targets are always permitted when they pass the other rules.
- A private, loopback, link-local, multicast, unspecified, or metadata target
  is rejected unless that exact normalized origin is in
  `permittedPrivateOrigins`.
- The permission is target-specific, so permission for
  `http://127.0.0.1:7010` does not permit another port, hostname, or protocol.
- HTTP is accepted only for an exact permitted loopback origin. Non-loopback
  HTTP remains rejected even if the target has been configured for private
  access.

Replace `maxRedirects` with a permanent redirect prohibition for authenticated
execution. A non-authenticated connector may retain separate bounded behavior
only if it is demonstrably not using `SecretEnvelope`; P2's simplest and safest
choice is to remove redirect following from the shared connector altogether.

Every 301/302/303/307/308 response must reject with `EGRESS_REDIRECT_BLOCKED`
before reading/parsing a final body. Never:

- follow a same-origin redirect;
- follow a cross-origin redirect;
- resend the request body;
- retain or forward `Authorization`;
- use a second DNS result for a redirected URL.

### 4.7 DNS-rebinding and address policy

Resolve the hostname with:

```ts
lookup(hostname, { all: true, verbatim: true })
```

Requirements:

1. Reject an empty result.
2. Validate every returned address, not only the selected first address.
3. Reject all of the following when not explicitly permitted for the exact
   origin:
   - `127.0.0.0/8`
   - `10.0.0.0/8`
   - `172.16.0.0/12`
   - `192.168.0.0/16`
   - `169.254.0.0/16`
   - `::1`
   - `fc00::/7`
   - `fe80::/10`
   - multicast (`224.0.0.0/4`, `ff00::/8`)
   - unspecified (`0.0.0.0`, `::`)
   - the current additional reserved/private ranges already rejected by
     `safe-execution.ts`
4. Preserve the existing rejection of IPv4-mapped IPv6 addresses until the
   package has a separately reviewed normalization policy.
5. Select one validated address and bind that exact address/family to the
   `node:https` socket through `lookup`, so a second DNS resolution cannot
   substitute another destination.
6. Keep the DNS lookup and socket dispatch inside one bounded abort signal.
7. Never include the resolved address, hostname, URL, or Authorization value
   in a thrown message crossing the worker boundary.

### 4.8 Subprocess and serialization isolation

`SafeProcessGroupRunner` remains non-credential-capable:

- It accepts only `command`, `args`, `cwd`, allowlisted `env`, and run context.
- It must not grow an envelope, lease, token, or broker option.
- Its caller-provided argument/env shape remains rejected by the gateway for
  authenticated HTTP and cannot be selected as the HTTP invoker.
- Before `spawn(...)`, validate args and env with the strict credential-free
  payload boundary; reject an actual `SecretEnvelope` or secret-shaped value.
- Continue to use `strictRedact` for captured logs and artifact bytes.
- Do not log raw `spawn` errors, `RequestInit`, environment values, or command
  arguments.

The worker's generic capability invoker/driver-return path must call
`assertCredentialFreePayload(...)` before a driver result crosses an Activity,
workflow, checkpoint, event, or model boundary. The current Temporal step
activity already calls this for step results; P2 tests must prove the
authenticated HTTP result has not bypassed that path.

## 5. File-by-file implementation specification

### 5.1 `packages/workflow-core/src/governance/broker-contracts.ts`

Make the smallest P2 contract correction:

1. Add `grant_revoked`, `consent_expired`, and
   `provider_account_mismatch` to `AccessLossReason`.
2. Retain existing reasons for P1/P3 compatibility; do not silently rename
   existing values.
3. Keep the five denial reasons in `CredentialLease` closed and exact.
4. Do not add an access-token getter or expose the `WeakMap`.
5. Do not add an execution-worker or capability-adapter import.

Update
`packages/workflow-core/src/__tests__/broker-contracts.type-test.ts`
to make all required access-loss/denial reason spellings assignable through
`CredentialLease` without assertions. Keep the test focused on P0/P1 runtime
types.

### 5.2 `packages/token-broker-client/src/http-token-broker-client.ts`

Update only P2 result parsing:

1. Extend the closed access-loss parser allowlist to the same complete
   `AccessLossReason` union.
2. Accept every closed non-enumerating denial reason currently in
   `CredentialLease`, not only `connection_unavailable`, after confirming the
   broker route's P0/P1 status mapping.
3. Continue to parse granted responses exclusively through
   `rehydrateCredentialLease(...)`.
4. Continue to fail closed with `TOKEN_BROKER_PROTOCOL_MISMATCH` on unknown
   keys, unknown discriminants, or unknown reasons.
5. Never place a response reason, connection ID, token, or URL in an error
   message.

Tests:

- table-test the four required access-loss reasons on `409`;
- table-test the five denied reasons on the route/status shape accepted by the
  P0 fixture contract;
- reject a plausible-but-unknown reason as protocol mismatch;
- prove the wire lease still reaches `rehydrateCredentialLease(...)`.

No `HttpTokenBrokerClient` dependency on `capability-adapter` is permitted.

### 5.3 `packages/token-broker-client/src/index.ts`

Do not export `fetchWithEnvelope` from this package. The client package remains
the acquisition/transport owner and must not depend on the capability adapter.

Its existing `consumeSecretEnvelope` re-export is a P1 compatibility surface.
P2 ESLint shall prohibit that symbol from being imported anywhere outside the
single `safe-execution.ts` consumer.

### 5.4 `packages/capability-adapter/src/index.ts`

Implement:

1. The adapter-local `CapabilityDriverKind`,
   `AuthenticatedHttpCapabilityInvoker`, and new gateway options above.
2. `resolveCredentialIntent` and exact intent-binding checks.
3. Fresh per-attempt broker acquisition in `dispatch(...)`.
4. Lease outcome translation to `AWAITING_REAUTH` or
   `CapabilityCredentialDeniedError`.
5. Exact same-origin and expiry checks before invoking the HTTP driver.
6. `authenticatedHttpInvoker` dispatch that receives the envelope in a
   narrowly scoped fourth-argument context.
7. Continued generic `CapabilityInvoker` behavior for unauthenticated
   subprocess/in-process work.
8. Credential-free serialization of receipts and staged records; do not add
   envelope fields to `StagedOperation`, `CapabilityReceipt`, or
   `StagedCapabilityPreview`.
9. Stable, sanitized errors:
   - `CAPABILITY_HTTP_WIRING_UNAVAILABLE`
   - `CAPABILITY_CREDENTIAL_INTENT_MISMATCH`
   - `CAPABILITY_CREDENTIAL_LEASE_MISMATCH`
   - `CAPABILITY_CREDENTIAL_DENIED`
   - `TOKEN_BROKER_PROTOCOL_MISMATCH`

Preserve current:

- policy/rule cascade;
- run binding;
- stage/commit argument digest checks;
- optimistic baseline checks;
- single-shot write checks;
- effect-ledger semantics.

Do not restructure `gateway.ts`; the live implementation remains in
`src/index.ts` for P2.

### 5.5 `packages/capability-adapter/src/safe-execution.ts`

Implement in this order:

1. Add `permittedPrivateOrigins` and injected `lookup` to connector options.
2. Replace `resolvePublicAddress(...)` with an exact address-policy function
   that validates every resolved record and returns one pinned record.
3. Replace redirect-following loop behavior with one-dispatch redirect
   rejection.
4. Tighten URL validation to reject userinfo and exact origin/protocol/port
   mismatch.
5. Retain content-type, response-size, UTF-8 decode, and strict redaction
   bounds.
6. Add `EnvelopeFetchInput<T>` and `fetchWithEnvelope<T>(...)`.
7. Make `consumeSecretEnvelope(...)` appear exactly once in production
   `capability-adapter` code: inside `fetchWithEnvelope`, immediately before
   bound request construction.
8. Add a redacted error sanitizer around DNS, socket, decode, and driver
   errors.
9. Keep subprocess execution independent and redaction-only. Do not import or
   accept an envelope in `SafeProcessRequest`.

The wrapper must use the existing connector's pinned `lookup` path. Do not make
a separate authenticated `fetch(...)` call that loses DNS pinning or introduces
a second unwrap path.

### 5.6 `packages/capability-adapter/src/__tests__/gateway.test.ts`

Extend with deterministic, zero-assertion tests:

1. `access_lost` for each required reason yields
   `PlatformError.code === 'AWAITING_REAUTH'`.
2. Each denied reason yields `CapabilityCredentialDeniedError` with only that
   reason; the HTTP invoker is never called.
3. Two sequential failed/reattempted operations cause two broker acquisitions;
   each intent has the matching attempt number.
4. Concurrent in-flight dedup still performs one actual broker acquisition
   and one external invocation.
5. A staged write does not acquire a lease.
6. An already-committed idempotent result does not acquire a new lease.
7. A subprocess/in-process driver never receives a fourth argument or
   envelope.
8. Mismatch cases fail before broker acquisition:
   - run ID;
   - operation key;
   - attempt;
   - capability ID;
   - tenant;
   - principal;
   - standing;
   - destination origin;
   - provider origin.
9. A granted lease whose `boundOrigin` or `expiresAt` differs from the
   expected runtime lease is rejected before the driver.
10. Invoker result cannot leak an envelope into the `CapabilityReceipt`.
11. Stringified thrown messages do not contain a canary access token.

Test broker doubles shall implement `TokenBroker` with `satisfies`, not `any`
or `as`.

### 5.7 `packages/capability-adapter/src/__tests__/safe-execution.test.ts`

Replace the current positive redirect-capable assumptions, if any, and add:

1. Successful exact-origin authenticated HTTPS request with a synthetic
   envelope and a validating typed decoder.
2. Rejection before socket/driver attach for:
   - `https://user@example.test`;
   - `https://example.test@evil.test`;
   - origin mismatch;
   - protocol mismatch;
   - host mismatch;
   - port mismatch;
   - explicit mismatched port in a normalized origin;
   - userinfo encoded/ambiguous cases accepted by `URL`.
3. Rejection of same-origin 302 and cross-origin 302:
   - only one outbound request;
   - destination redirect handler not called;
   - no second DNS lookup;
   - no Authorization value appears in captured forwarded headers.
4. Injected DNS answers containing:
   - `169.254.169.254`;
   - `127.0.0.1`;
   - `10.1.2.3`;
   - `172.16.1.1`;
   - `192.168.1.1`;
   - `::1`;
   - `fc00::1`;
   - `fe80::1`;
   and mixed public/private results; any prohibited member rejects the set.
5. Exact private endpoint opt-in:
   - `http://127.0.0.1:7010` works only when that exact origin is admitted;
   - a different port remains blocked;
   - `http://10.1.2.3` remains blocked;
   - an admitted `https://private.example.test` still requires all resolved
     records to be covered by the exact private-origin decision.
6. Expired envelope rejection before `consumeSecretEnvelope(...)` and before
   socket dispatch.
7. Error canaries:
   - token in thrown socket error;
   - token in response decode failure;
   - `Authorization` text in error;
   - URL with userinfo.
   Assert the outward errors never contain those values.
8. Subprocess:
   - envelope-shaped environment and argument attempts are rejected;
   - subprocess stdout/stderr containing token canaries are redacted both
     inline and in `ArtifactSink`;
   - runner types expose no envelope/lease field.

For a simulated server, capture only header presence for successful routing or
compare the redacted result. Do not persist or snapshot the raw Authorization
value outside the minimal test double.

### 5.8 New `packages/capability-adapter/src/__tests__/envelope-boundary.type-test.ts`

Add a compile-only type test:

```ts
import {
  fetchWithEnvelope,
  type CapabilityGatewayOptions,
  type AuthenticatedHttpCapabilityInvoker,
} from '../index.js';
import type {
  CredentialLease,
  SecretEnvelope,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';
```

Required checks:

- `fetchWithEnvelope` accepts `SecretEnvelope` and `EnvelopeFetchInput<T>`.
- `TokenBrokerWireLease` is rejected by `fetchWithEnvelope`.
- raw token projection fields are not available on `SecretEnvelope`.
- `SafeProcessRequest.env` cannot receive an envelope or lease.
- `authenticatedHttpInvoker` is the only invoker type receiving
  `SecretEnvelope`.
- `CapabilityGatewayOptions.tokenBroker` is a `TokenBroker`, not a wire DTO or
  bundle.
- each expected negative case uses `@ts-expect-error`.
- no `any`, no `as`, and no declared fake implementation imported from the
  client package.

### 5.9 `packages/token-broker-client/src/__tests__/wire-lease.type-test.ts`

Remove the P1 temporary local declaration:

```ts
declare function fetchWithEnvelope<T>(...)
```

Keep this file responsible for:

- wire JSON is not `CredentialLease`;
- wire JSON is not `SecretEnvelope`;
- wire JSON cannot be passed to the privileged consumer;
- `rehydrateCredentialLease(...)` is required.

Remove envelope HTTP type assertions from this test because importing
`capability-adapter` from `token-broker-client` would violate the DAG. The new
capability-adapter `.type-test.ts` becomes the authoritative runtime egress
type test.

### 5.10 `packages/capability-adapter/package.json`

No dependency addition is expected: it already declares
`@ai-crew-suite/token-broker-client` and
`@ai-crew-suite/workflow-core`.

Do not add `node` networking packages. Use the existing Node built-ins and
`RequestInit` DOM types.

Keep the root-only and `./broker` export map closed. P2 `fetchWithEnvelope` is
exported from the package root through `src/index.ts`; no deep subpath is
added.

### 5.11 `apps/execution-worker/src/main.ts`

Implement:

1. `resolveWorkerTokenBroker(...)`.
2. Exact worker-local types for capability composition:

   ```ts
   interface WorkerCapabilityRuntime {
     readonly gateway: CapabilityGateway;
   }
   ```

   Prefer a port that supplies the already configured registry/invoker/gateway
   policies rather than duplicating capability policy in worker source. If the
   final worker shape constructs the gateway, the constructor inputs must be
   added to `WorkerRuntimePorts` explicitly:

   ```ts
   readonly capabilityGateway?: {
     readonly registry: CapabilityRegistry;
     readonly runStore: RunStore & Partial<RunBindingStore>;
     readonly invoker: CapabilityInvoker;
     readonly authenticatedHttpInvoker: AuthenticatedHttpCapabilityInvoker;
     readonly options: Omit<CapabilityGatewayOptions, 'tokenBroker'>;
   };
   ```

3. Construct one `CapabilityGateway` per worker process before
   `createWorkerActivities(...)` and pass the effective broker in its options.
4. Add capability handling to `stepAdapter.matches(...)` for pinned
   `input.kind === 'capability'`.
5. Resolve:
   - `CapabilityDescriptor` by exact `input.capability` through the frozen
     registry;
   - run identity/tenant/principal from `input.identity`;
   - operation key from `input.operationRef`;
   - attempt from `ports.streaming?.attempt` or
     `temporalActivityInfo().attempt`.
6. Call `gateway.invoke(...)`.
7. Return only the credential-free result/receipt shape accepted by the step
   activity. For `AWAITING_REAUTH` and closed denials, return the canonical
   sanitized envelope described in §4.4.
8. Use the existing activity abort/cancellation signal for broker acquisition.
9. Fail startup if a capability HTTP runtime is declared but no effective
   broker, HTTP invoker, intent resolver, or run store binding exists.
10. Preserve all existing reauth, inference, streaming, vector, and prompt
    context behavior.

Do not add `ExternalBrokerBundleV1` detection by duck-typing capability
behavior beyond the existing `protocolVersion` check.

### 5.12 `apps/execution-worker/src/start.ts`

1. Import `HttpTokenBrokerClient` from
   `@ai-crew-suite/token-broker-client`.
2. Construct one default client:

   ```ts
   const tokenBrokerInternalServiceToken =
     required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
   const tokenBroker = new HttpTokenBrokerClient({
     baseUrl: `http://127.0.0.1:${brokerPort}`,
     internalServiceToken: tokenBrokerInternalServiceToken,
     allowInsecureHttpInDev: true,
   });
   ```

3. Reuse the exact token string for the existing `WorkerRuntimeConfig` field;
   do not reread or duplicate config.
4. Pass `tokenBroker` in the runtime ports object to
   `startExecutionWorker(...)`.
5. Do not log the base URL with credentials or any token.
6. Keep the worker restricted to loopback in local development.
7. Do not construct the default client in `main.ts`; production composition
   roots remain responsible for concrete `HttpTokenBrokerClient` creation.

External overrides continue through:

```ts
createExecutionWorker({ tokenBroker: bundleOrDirectBroker })
```

and retain the existing conflict rejection when both factory and runtime ports
provide a broker.

### 5.13 `apps/execution-worker/src/__tests__/token-broker-wiring.test.ts`

Extend:

1. Direct `TokenBroker` resolves to itself.
2. `ExternalBrokerBundleV1` resolves to `bundle.acquire`.
3. `mergeWorkerRuntimePorts(...)` still rejects two explicit brokers.
4. `createExecutionWorker(...)` forwards a bundle into the gateway path.
5. A test gateway/runtime confirms `bundle.acquire.acquire(...)` receives the
   capability intent; `.resolve(...)` is not selected as the capability call.
6. A startup wiring test proves the effective broker reaches gateway
   construction before activities are created.
7. A capability activity with `access_lost` returns a Node error envelope with
   `code: 'AWAITING_REAUTH'`, `disposition: 'suspend'`, and no provider/token
   details.
8. A capability activity with each denied reason returns one stable
   `POLICY_DENIED` envelope and never executes the HTTP driver.
9. Two attempts produce two broker `acquire(...)` calls.
10. No raw envelope appears in Activity input, captured events, result, or
    logged failure output.

Use typed spy functions and `satisfies`; do not use `JSON.parse(...)` type
assertions to construct negative bundles. Build an `unknown` validation input
through a normal helper if needed.

### 5.14 `apps/execution-worker/package.json`

Add the real P2 production edge:

```json
"@ai-crew-suite/capability-adapter": "workspace:*"
```

Keep `@ai-crew-suite/token-broker-client`.

Do not add capability-adapter as a dev dependency only: `main.ts` production
code imports it.

### 5.15 `apps/execution-worker/tsconfig.json`

The live file already references
`../../packages/capability-adapter`; preserve it. No new reference is required.

Do not add a deep import or source-path reference.

### 5.16 `packages/capability-adapter/src/__tests__/...`

Create or update only focused tests:

- `gateway.test.ts`
- `safe-execution.test.ts`
- `envelope-boundary.type-test.ts`

Do not put new tests directly beside source; keep all tests in the existing
`src/__tests__` directory.

### 5.17 `eslint.config.mjs`

Add P2 rules in addition to existing package DAG rules:

1. Production `worker-root` must be allowed to import:
   - `@ai-crew-suite/capability-adapter`;
   - `@ai-crew-suite/token-broker-client`.
2. Restrict `consumeSecretEnvelope` symbol imports:
   - files:
     `packages/capability-adapter/src/**/*.{ts,tsx}` and
     `apps/execution-worker/src/**/*.{ts,tsx}`;
   - ignore exactly
     `packages/capability-adapter/src/safe-execution.ts`;
   - forbid the symbol from both
     `@ai-crew-suite/workflow-core` and
     `@ai-crew-suite/token-broker-client`.
3. Keep the test override able to import gateway/fetch types for tests.
4. Add a rule that `apps/execution-worker/src` cannot import the envelope
   consumer symbol even through the token-broker-client re-export.
5. If ESLint's import rule cannot distinguish a barrel re-export from a direct
   import at runtime, prohibit the symbol import list and also add an explicit
   source scan test. The source scan is not a substitute for ESLint.

Do not exempt all of `capability-adapter`; the sole production exemption is
`safe-execution.ts`.

### 5.18 `.dependency-cruiser.cjs`

Add structural rules that ESLint cannot express:

1. `execution-worker` may depend on `capability-adapter` and
   `token-broker-client`, but not the broker runtime/providers/application.
2. `capability-adapter/src` may depend on `token-broker-client` and
   `workflow-core`, but not any broker app/runtime/provider.
3. `token-broker-client` still may not depend on `capability-adapter`.
4. `execution-worker` and `capability-adapter` may import only public package
   export-map roots, never:
   - `packages/capability-adapter/src/**`;
   - `packages/token-broker-client/src/**`;
   - `packages/workflow-core/src/governance/broker-contracts.ts`.
5. Add negative architecture fixtures for:
   - client -> capability-adapter;
   - worker -> capability-adapter deep source path;
   - worker -> workflow-core broker-contract implementation path;
   - capability-adapter -> broker runtime/provider.

Dependency-cruiser is module/path based, so it cannot enforce an individual
exported symbol. The exact symbol-level prohibition belongs to ESLint plus the
source-count Vitest test. The combined gate verifies the public DAG and the
single privileged consumer.

### 5.19 `scripts/check-token-broker-package-boundaries.mjs`

No manifest change is required if the existing script continues to permit:

- capability-adapter -> token-broker-client and workflow-core;
- worker as a composition root with capability-adapter/token client.

If the script checks worker's dependency graph, update its allowlist narrowly
for the new real edge. Do not weaken the token-broker-client-only-workflow-core
rule.

### 5.20 `package.json`

The root already provides:

- `yarn typecheck`
- `yarn test:unit`
- `yarn lint`
- `yarn depcruise`

`depcruise` already includes all P2 production source roots. Do not add a
duplicate command unless a verified boundary-test script is genuinely needed.

No root dependency or workspace addition is required because both P2 packages
already exist.

## 6. Step-by-step execution order

Implement in this exact dependency order.

### Step 1: Freeze the result vocabulary

1. Update `AccessLossReason` and the client access-loss parser.
2. Update denial parser coverage.
3. Run the focused workflow-core and token-client type/unit tests.
4. Stop if wire parsing requires any capability-adapter dependency.

### Step 2: Establish the adapter's envelope/driver contracts

1. Add adapter-local driver kinds and the dedicated authenticated HTTP invoker.
2. Add `CapabilityCredentialDeniedError`.
3. Add `tokenBroker`, intent resolver, kind resolver, and signal resolver to
   gateway options.
4. Add exact intent and destination validation helpers without changing the
   generic `CapabilityInvoker`.

### Step 3: Add trusted authenticated egress

1. Harden `GovernedHttpConnector` URL/DNS/redirect behavior.
2. Implement `fetchWithEnvelope<T>(...)`.
3. Ensure exactly one production
   `consumeSecretEnvelope(...)` call site.
4. Add safe error normalization and response decoder typing.

### Step 4: Wire per-attempt gateway acquisition

1. Add the broker-acquisition branch in `CapabilityGateway.dispatch(...)`.
2. Translate access loss and denials.
3. Keep envelope-free stage/receipt/ledger records.
4. Run gateway tests before wiring the worker.

### Step 5: Add worker composition

1. Add `resolveWorkerTokenBroker(...)`.
2. Add capability runtime/gateway construction inputs to `WorkerRuntimePorts`.
3. Construct one gateway before `createWorkerActivities(...)`.
4. Add capability dispatch to `stepAdapter` and canonical error conversion.
5. Add production dependency/ESLint allowance.

### Step 6: Add the local default client

1. Construct `HttpTokenBrokerClient` in `start.ts`.
2. Pass it in runtime ports.
3. Keep `tokenBrokerVerificationUrl` unchanged for reauthentication.
4. Verify `createExecutionWorker` external-bundle override remains supported.

### Step 7: Add type and boundary enforcement

1. Replace the P1 stand-in `fetchWithEnvelope` declaration in
   `wire-lease.type-test.ts`.
2. Add the capability-adapter envelope type test.
3. Add ESLint symbol restrictions.
4. Add dependency-cruiser module/DAG rules and fixtures.
5. Add exact source-call-count test.

### Step 8: Add security canaries and integration tests

1. Gateway per-attempt and result-mapping tests.
2. Worker startup-to-activity integration test.
3. URL/origin/redirect/DNS tests.
4. Process, log, error, artifact, and workflow redaction tests.
5. Private endpoint opt-in tests.

### Step 9: Final cleanup and validation

1. Remove any temporary `declare function fetchWithEnvelope`.
2. Search all changed paths for `any`, type assertions, direct secret access,
   and direct `consumeSecretEnvelope` imports/calls.
3. Run workspace checks, architecture checks, and diff hygiene.
4. Resolve failures without weakening the egress or package-boundary rules.

## 7. Exact search and removal checks

Run after implementation and before exit gates:

```sh
rg -n "consumeSecretEnvelope" \
  packages/capability-adapter/src \
  apps/execution-worker/src
```

Expected production result:

- exactly one call/import in
  `packages/capability-adapter/src/safe-execution.ts`;
- zero occurrences in `apps/execution-worker/src`;
- test references may mention the symbol only when asserting the boundary.

```sh
rg -n "declare function fetchWithEnvelope" \
  packages/token-broker-client/src \
  packages/capability-adapter/src
```

Expected result: zero.

```sh
rg -n "@ai-crew-suite/capability-adapter" \
  packages/token-broker-client/src
```

Expected result: zero, including type tests.

```sh
rg -n "(accessToken|Authorization:|authorization.*Bearer|SecretEnvelope)" \
  apps/execution-worker/src
```

Review every match manually. Production matches must be type-only composition
references or redaction tests; no raw token construction or envelope
serialization is permitted in worker source.

```sh
rg -n "\\bany\\b|\\sas\\s" \
  packages/capability-adapter/src/__tests__/gateway.test.ts \
  packages/capability-adapter/src/__tests__/safe-execution.test.ts \
  packages/capability-adapter/src/__tests__/envelope-boundary.type-test.ts \
  apps/execution-worker/src/__tests__/token-broker-wiring.test.ts \
  packages/token-broker-client/src/__tests__/wire-lease.type-test.ts
```

Expected result: zero. The word `any` must not occur in comments added to these
tests, either.

```sh
rg -n "redirect:\\s*['\"](follow|manual)['\"]" \
  packages/capability-adapter/src \
  apps/execution-worker/src
```

Expected result: zero for authenticated capability egress. P2 uses
`redirect: 'error'` or rejects the redirect before retry.

```sh
rg -n "fetch\\s*\\(" \
  packages/capability-adapter/src \
  apps/execution-worker/src
```

Review each P2 capability-egress match. No authenticated path may call global
`fetch` directly; `fetchWithEnvelope` must own the unwrap and the pinned
transport. Existing unauthenticated startup/manifest requests remain outside
the authenticated capability path.

```sh
rg -n "node:child_process|spawn\\(" \
  packages/capability-adapter/src \
  apps/execution-worker/src
```

Review every production match and prove no caller passes
`SecretEnvelope`/`CredentialLease` to `args`, `env`, or stdin.

```sh
git --no-pager diff --check
```

Expected result: no output and exit code 0.

## 8. Required tests

### 8.1 Capability-adapter unit tests

Required exact behaviors:

- fresh lease per actual HTTP attempt;
- no acquisition for stage;
- no caching across attempts;
- access-loss-to-`AWAITING_REAUTH`;
- all five structured denial reasons;
- exact origin, host, port, scheme, and allowed-origin validation;
- userinfo/`@` rejection;
- expiration rejection;
- same-origin 302 rejection;
- cross-origin 302 rejection;
- no Authorization forwarding;
- DNS rebinding rejection for
  `169.254.169.254` and `127.0.0.1`;
- all requested IPv4/IPv6 private/link-local ranges;
- explicit exact private-origin opt-in;
- mixed DNS public/private answers rejected;
- token redaction in socket, decode, log, artifact, and gateway errors;
- envelope/projection not returned in driver results or receipts;
- subprocess environment/argument isolation.

### 8.2 Worker integration tests

Required exact behaviors:

- direct broker reaches gateway;
- bundle `.acquire` reaches gateway;
- `.resolve` is not selected for direct capability acquisition;
- local startup creates a default `HttpTokenBrokerClient`;
- conflict between factory and port brokers still fails;
- capability Activity converts access loss to a returned `AWAITING_REAUTH`
  Node envelope;
- denial returns a structured, stable `POLICY_DENIED` Node envelope;
- no envelope/wire lease/token reaches Temporal input, result, checkpoint,
  event payload, OTel attribute, or logger;
- attempt value comes from Temporal activity info and matches
  `CredentialIntent.attempt`.

### 8.3 Type tests

Required `@ts-expect-error` checks:

- `TokenBrokerWireLease` -> `CredentialLease`;
- `TokenBrokerWireLease` -> `SecretEnvelope`;
- `TokenBrokerWireLease` -> `fetchWithEnvelope`;
- `SecretEnvelope.accessToken`;
- `SecretEnvelope.secret`;
- envelope into `SafeProcessRequest.args`;
- envelope into `SafeProcessRequest.env`;
- `CredentialLease` into subprocess args/env;
- `ExternalBrokerBundleV1` assigned directly to the gateway's
  `tokenBroker` option;
- unauthenticated invoker signature receiving an envelope.

The positive type path must show:

```ts
rehydrateCredentialLease(wireLease).status === 'granted'
```

then pass only `hydratedLease.credential` to `fetchWithEnvelope(...)`.

## 9. Exit verification commands

Run in a shell with the repository Node version active:

```sh
nvm use 22.21.1
```

Run focused P2 typechecks:

```sh
yarn workspace @ai-crew-suite/workflow-core typecheck
yarn workspace @ai-crew-suite/token-broker-client typecheck
yarn workspace @ai-crew-suite/capability-adapter typecheck
yarn workspace @ai-crew-suite/execution-worker typecheck
```

Run focused P2 unit suites:

```sh
yarn workspace @ai-crew-suite/workflow-core test:unit
yarn workspace @ai-crew-suite/token-broker-client test:unit
yarn workspace @ai-crew-suite/capability-adapter test:unit
yarn workspace @ai-crew-suite/execution-worker test:unit
```

Run full repository gates required by the phase:

```sh
yarn typecheck
yarn test:unit
yarn lint
yarn depcruise
git --no-pager diff --check
```

Use `--force` on root typecheck/lint only when root configuration changed and
Turbo could otherwise reuse a cache:

```sh
yarn typecheck --force
yarn lint --force
```

## 10. P2 exit criteria

P2 is complete only when all of the following are true:

1. A configured direct broker, `ExternalBrokerBundleV1.acquire`, or local
   default client reaches `CapabilityGateway` in
   `apps/execution-worker`.
2. Each real HTTP operation attempt acquires one fresh lease; no granted lease
   is cached between attempts.
3. `access_lost` produces `AWAITING_REAUTH`, and denied results produce stable
   non-enumerating capability denials.
4. `fetchWithEnvelope(...)` is the only production call site for
   `consumeSecretEnvelope(...)`.
5. No other capability-adapter or execution-worker module unwraps the
   envelope, imports the token carrier, or constructs an Authorization header
   from an envelope.
6. Exact origin matching, userinfo rejection, HTTPS policy, redirect
   prohibition, DNS pinning, and private-address rejection all happen before
   token attachment/socket dispatch.
7. Same-origin and cross-origin redirects are rejected, with no header retained
   or forwarded.
8. `169.254.169.254`, `127.0.0.1`, and all listed private/loopback/link-local
   IPv4/IPv6 ranges are covered by negative tests, plus exact opt-in tests.
9. No raw envelope/token reaches subprocess args/env/stdin, workflow state,
   checkpoints, events, OTel, logs, artifacts, driver results, or sanitized
   errors.
10. `wire-lease.type-test.ts` no longer contains a fake
    `fetchWithEnvelope` declaration; the real capability-adapter type is
    tested without violating the client -> capability-adapter DAG.
11. New/modified P2 tests contain zero `any` and zero type assertions.
12. Workspace typechecks/tests, lint, dependency-cruiser, package-boundary
    checks, search/removal checks, and `git diff --check` all pass.
