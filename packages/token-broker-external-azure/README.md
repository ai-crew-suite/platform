# Azure Key Vault external token broker

This private workspace package exposes one closed public factory,
`createAzureExternalBrokerBundle`. It resolves an exact Azure Key Vault Secrets
secret version for each configured provider, tenant, account, region, and
destination mapping. It exposes only credential acquisition and, when explicitly
configured, an exact external-consent origin.

The package does not include the Azure SDKs. Install
`@azure/keyvault-secrets` and `@azure/identity` in the operator composition
workspace. Both are optional peer dependencies so SDK absence is reported as:

```text
EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING
```

The diagnostic's `missingPeerPackage` and `installGuidance` identify the exact
package that must be installed.

## Configuration

All values below are required except values marked optional:

```ts
await createAzureExternalBrokerBundle({
  externalProvider: 'azure-key-vault-secrets',
  pinnedVaultOrigin: 'https://example-vault.vault.azure.net',
  vaultAccount: 'example-vault',
  tenantId: '11111111-1111-4111-8111-111111111111',
  subscriptionId: '22222222-2222-4222-8222-222222222222',
  allowedRegions: ['eastus2'],
  secrets: [{
    tenantRef: 'tenant-a',
    providerAccountId: 'provider-account-a',
    providerInstanceId: 'azure-service-a',
    destinationOrigin: 'https://api.example.com',
    secretName: 'service-token',
    secretVersion: '0123456789abcdef0123456789abcdef',
    region: 'eastus2',
    grantedScopes: ['read:resource'],
  }],
  workloadIdentity: {
    kind: 'azure-workload-identity',
    assumptions: 'The pod identity is bound to the pinned vault and tenant.',
  },
  timeoutMs: 5000,
  maximumSecretBytes: 32768,
  externalConsentUrl: 'https://portal.example.com',
});
```

The Azure secret must be enabled, have a bounded expiry, and carry exact tags:

- `ai-crew-suite-vault-account-id`;
- `ai-crew-suite-subscription-id`; and
- `ai-crew-suite-region`.

Its value must be a closed protocol-v1 JSON wire lease. The package reads that
value and the required metadata only. A successful acquisition is converted
through the client rehydration boundary; raw secret material is never exposed
on the bundle, lease, or startup diagnostic.

For deterministic tests, inject `dependencies.transport`. To test startup
composition, inject `dependencies.loadOptionalPeer`; otherwise the two optional
peers are loaded dynamically. Supplying a transport performs no peer load and
still executes one transport operation per valid acquisition. HTTP loopback is
accepted only through the explicit `allowLoopbackDevelopment` option.

Binding and management ports are intentionally absent. A missing consent URL
also leaves the consent port absent.
