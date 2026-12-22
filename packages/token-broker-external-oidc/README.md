# `@ai-crew-suite/token-broker-external-oidc`

Zero-SDK external broker adapter for pinned OIDC/RFC 8693 token exchange.

The factory returns an `ExternalBrokerBundleV1` registered with
`token-broker-client`. It exposes acquisition and optional external consent.
Connection binding and management are intentionally omitted.

```ts
import { createOidcExternalBrokerBundle } from '@ai-crew-suite/token-broker-external-oidc';

const bundle = createOidcExternalBrokerBundle({
  externalProvider: 'oidc-rfc8693',
  providerInstanceId: 'primary-oidc',
  providerAccountId: 'service-account',
  providerOrigin: 'https://issuer.example.com',
  issuer: 'https://issuer.example.com/tenant',
  tokenEndpoint: 'https://issuer.example.com/oauth/token',
  approvedIssuers: ['https://issuer.example.com/tenant'],
  audience: 'https://api.example.com',
  requestedTokenType:
    'urn:ietf:params:oauth:token-type:access_token',
  allowedScopes: ['api:read'],
  destinationOrigin: 'https://api.example.com',
  workloadIdentity: {
    kind: 'kubernetes-jwt',
    assumptions: 'A platform-projected token is available for this workload.',
  },
  workloadTokenInput: {
    mechanism: 'kubernetes-jwt',
    subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
    readToken: async () => loadProjectedWorkloadToken(),
  },
});
```

`readToken` is invoked for every acquisition and must return a fresh bounded
subject token. Callers should provide a source tied to their workload identity;
the adapter never reads environment variables or filesystem paths itself.

All network calls use the client's exact-endpoint `ExternalJsonHttpClient`.
HTTPS is required except for an explicitly enabled canonical loopback test
endpoint. Redirects are not followed, DNS is checked against the injected
policy, caller cancellation is merged with a timeout, and response bytes are
bounded.

Configuration is closed and fails before dispatch. Issuer, provider account,
provider instance, audience, and destination origin mismatches are never sent to
another endpoint. Consent is exposed only when `externalConsentUrl` is a safe,
exact configured URL. No fallback broker or local token storage exists.
