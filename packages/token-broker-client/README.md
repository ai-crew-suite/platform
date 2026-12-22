# `@ai-crew-suite/token-broker-client`

Safe client-side Token Broker transports for platform and worker composition.
Phase P1 owns HTTP exchange and public OAuth construction; it does not implement
broker custody, provider exchange, persistence, or browser OAuth routes.

## Security boundary

- Wire leases enter only through `rehydrateCredentialLease(...)`.
- Runtime secrets remain inside the workflow-core `SecretEnvelope` WeakMap.
- Envelope serialization, string conversion, and inspection use
  `[REDACTED SecretEnvelope]`.
- Non-loopback outbound targets require HTTPS.
- P1 transports use one bounded streaming HTTP helper with redirect blocking,
  caller/timeout abort composition, and no raw body diagnostics.
- The package has no Backstage, Express, database, KMS, or provider SDK
  dependency.

## Public transports

| Client | Route |
| --- | --- |
| `HttpTokenBrokerClient` | `POST /internal/v1/tokens/exchange` |
| `ConnectionBindingClient` | lookup and verify-reauth routes |
| `ConnectionManagementClient` | list and revoke routes |
| `OAuthCallbackExchangeClient` | `POST /internal/v1/oauth/exchange-callback` |
| `OAuth2AuthorizationBuilder` | provider authorization URL generation |

Each transport consumes the closed root package export. It does not expose raw
response parsers, deep paths, broker-private custody types, or route constants.

## Versioned extension bundle

External capability adapters register a protocol-v1 bundle; acquisition is
required while binding, management, and consent remain explicit capabilities:

```ts
const bundle: ExternalBrokerBundleV1 = {
  protocolVersion: 1,
  acquire: externalClient,
  binding,
  management,
  consent,
};
registerExternalBrokerBundle(bundle, {
  externalProvider: 'oidc-main',
  implementationPackage: '@ai-crew-suite/token-broker-external-oidc',
  implementationVersion: '0.0.1',
  protocolVersion: 1,
  workloadIdentity: {
    kind: 'kubernetes-jwt',
    assumptions: 'The deployment supplies a short-lived workload token.',
  },
  consent: 'configured',
  optionalCapabilities: {
    binding: false,
    management: false,
    consent: true,
  },
});

tokenBrokerClientExtensionPoint.setClient(bundle);
```

The enumerable bundle remains closed to `protocolVersion`, `acquire`, and the
three optional ports. Adapter identity and startup diagnostics are held in a
module-private `WeakMap` by `registerExternalBrokerBundle(...)`.
`validateExternalBrokerBundle(...)` verifies the exact shape, numeric protocol
version, provider identity, and registered metadata before composition.
Diagnostics are secret-free and never contain fallback credentials or vendor
object identifiers.

Official adapters use `ExternalJsonHttpClient` for pinned HTTPS JSON
transports. It rejects redirects, userinfo, fragments, private or rebinding
DNS targets, caller/timeout cancellation, malformed JSON, and bounded-response
violations. It is separate from the fixed-route P1 `HardenedHttpClient`.

Backstage integration calls `setClient(bundle)`. Worker composition carries the
same bundle:

```ts
const start = createExecutionWorker({ tokenBroker: bundle });
await start(workerConfig, workerPorts);
```

There is no silent fallback from an external bundle to the local broker. A
missing optional capability fails explicitly when that operation is attempted.

## Deployment scope

Local `kms-envelope-custody` composition uses the built-in HTTP transports.
External broker implementations are supplied by the Tier 1 P10 adapters or
organization-owned packages using the registration helper. The client package
does not include AWS, GCP, Azure, Vault, OIDC, database, or browser-route SDKs.
