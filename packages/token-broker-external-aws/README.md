# `@ai-crew-suite/token-broker-external-aws`

Sovereignty-pinned AWS Secrets Manager external-broker adapter.

The adapter intentionally has no binding or connection-management port. Its
public factory, `createAwsExternalBrokerBundle`, exposes only acquisition and
an optional injected consent port. The AWS SDK is an optional peer:

```sh
yarn add @aws-sdk/client-secrets-manager
```

Configuration must pin one 12-digit AWS account, one allowed region, the exact
Secrets Manager endpoint origin, provider-to-secret mappings, and each
provider's destination origin. ARN mappings are validated for account and
region before dispatch. The workload identity kind must describe one of IRSA,
web identity, or the default provider chain; identity assumptions are public,
non-secret startup metadata.

```ts
const bundle = await createAwsExternalBrokerBundle({
  accountId: '123456789012',
  region: 'us-east-1',
  allowedRegions: ['us-east-1'],
  pinnedSecretManagerEndpoint:
    'https://secretsmanager.us-east-1.amazonaws.com',
  workloadIdentity: {
    kind: 'irsa',
    assumptions: 'The deployed workload role is fixed by operator policy.',
  },
  secretMappings: [
    {
      providerInstanceId: 'production-github',
      secretId:
        'arn:aws:secretsmanager:us-east-1:123456789012:secret:github',
      destinationOrigin: 'https://api.github.com',
    },
  ],
});
```

Secrets must contain one protocol-v1 JSON wire lease. The adapter projects
only `SecretString` (or explicitly enabled `SecretBinary`), validates the closed
wire shape and all sovereignty bindings, and rehydrates the lease through
`token-broker-client`. For deterministic tests, inject `transport`; to test SDK
startup behavior, inject `sdkLoader`.
