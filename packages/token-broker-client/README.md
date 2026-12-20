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

tokenBrokerClientExtensionPoint.setClient(bundle);
```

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
External broker implementations are supplied by separately reviewed P10
adapters or organization-owned packages. P1 does not provide or imply AWS, GCP,
Azure, Vault, OIDC, browser-route, or database behavior.
