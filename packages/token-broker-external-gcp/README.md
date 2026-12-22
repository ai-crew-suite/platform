# GCP Secret Manager external broker

`@ai-crew-suite/token-broker-external-gcp` provides the P10 Google Cloud
Secret Manager implementation of `ExternalBrokerBundleV1`.

The adapter intentionally has no broker, database, KMS, or provider-runtime
dependency. Install its optional peer in the composition workspace:

```sh
yarn add @google-cloud/secret-manager
```

The factory accepts a closed, public-safe configuration containing:

- the exact Google Cloud project and optional location;
- an allowed region/residency ceiling;
- one pinned Secret Manager endpoint;
- exact provider, account, destination, and immutable SecretVersion mappings;
- bounded timeout, payload, token lifetime, and scope values; and
- an explicit ADC, workload identity federation, or injected identity kind.

Example:

```ts
const bundle = await createGcpExternalBrokerBundle({
  externalProvider: 'gcp-secret-manager',
  projectId: 'tenant-project',
  location: 'us-central1',
  allowedRegions: ['us-central1'],
  pinnedSecretManagerEndpoint:
    'https://secretmanager.us-central1.rep.googleapis.com',
  secretVersionMappings: [{
    providerInstanceId: 'github-production',
    providerAccountId: 'credential-account',
    destinationOrigin: 'https://api.github.com',
    secretVersionResource:
      'projects/tenant-project/locations/us-central1/secrets/github/versions/1',
    region: 'us-central1',
    tokenType: 'Bearer',
    grantedScopes: ['repo:read'],
    leaseTtlSeconds: 300,
  }],
  workloadIdentity: {
    kind: 'workload-identity-federation',
    assumptions: 'The workload identity is restricted to the pinned project.',
  },
});
```

The factory dynamically loads the peer unless an injectable transport or SDK
loader is supplied. It exposes only credential acquisition plus an optional
external-consent URL; binding and management are omitted. Upstream payloads
are projected through `rehydrateCredentialLease` and never returned as SDK
objects.
