# Vault/OpenBao external token broker

`@ai-crew-suite/token-broker-external-vault` provides a zero-SDK Vault/OpenBao
adapter for KV v2 and dynamic secrets. Its public root exposes only
`createVaultExternalBrokerBundle` and the closed configuration types.

The factory registers `ExternalBrokerBundleV1` metadata, validates the complete
bundle, and returns only the bundle. The bundle exposes `acquire`; it adds
`consent` only when `externalConsentUrl` is configured. It never exposes
binding or management.

Provider instances are mapped immutably to one KV mount/path or one dynamic
role. Workflow intents cannot select a Vault path. The adapter validates the
intent, provider instance, account, destination origin, and ordered permission
set before dispatch. Every secret is fetched once through the client's bounded
JSON transport and rehydrated through `rehydrateCredentialLease`.

Authentication supports:

- `token`: a directly injected Vault token;
- `approle`: exact role and secret IDs exchanged at one configured login mount;
- `injected-workload`: an injected provider that returns an already scoped Vault
  token.

KV v2 mappings project exactly one configured `secretField`. Dynamic mappings
project only configured `credentialFields`; Vault lease identifiers and
response metadata are never included in runtime credential data. The endpoint,
namespace, account, cluster, destination, timeout, and response ceilings are
startup-frozen.

```ts
const bundle = createVaultExternalBrokerBundle({
  externalProvider: 'vault',
  pinnedSecretManagerEndpoint: 'https://vault.example.com',
  namespace: 'platform',
  accountId: 'account-production',
  clusterId: 'cluster-primary',
  auth: {
    mode: 'token',
    token: process.env.VAULT_TOKEN,
  },
  mappings: [{
    kind: 'kv-v2',
    providerInstanceId: 'payments-vault',
    mount: 'secret',
    path: 'payments/runtime',
    secretField: 'token',
    destinationOrigin: 'https://payments.example.com',
    requiredPermissions: ['payments:read'],
    tokenType: 'vault-kv-v2',
    leaseTtlSeconds: 300,
  }],
});
```

Non-loopback HTTP and unpinned endpoints are rejected. Loopback HTTP is
available only through the explicit test-only opt-in.
