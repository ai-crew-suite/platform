# Token Broker Boundary Fixtures

The positive fixtures demonstrate the only approved package edges, including
composition-root-only AWS, GCP, and Azure KMS adapter ownership. They also
prove that apps/token-broker is the only production composition root for the
OAuth2 provider implementation. Capability-adapter cannot reach provider
implementation code, including through its compatibility shim. Every
source fixture under `forbidden-imports/` and `forbidden-deep-paths/` is an
intentional negative gate and MUST produce both a named ESLint diagnostic and a
named dependency-cruiser diagnostic. Manifest fixtures MUST be rejected by the
manifest checker.

The `@ai-crew-suite/storage-postgres/broker` entrypoint and the underlying
`packages/storage-postgres/src/broker.ts` implementation are broker-app-only.
The former storage compatibility exception for P6 has been removed; consumers
must use the approved root ports instead.

The P10 package allowlist is deliberately closed:

| Package | Approved internal production edges |
| --- | --- |
| `token-broker-external-testkit` | `token-broker-client`, `workflow-core` |
| `token-broker-external-oidc` | `token-broker-client`, `workflow-core` |
| `token-broker-external-vault` | `token-broker-client`, `workflow-core` |
| `token-broker-external-aws` | `token-broker-client`, `workflow-core` |
| `token-broker-external-gcp` | `token-broker-client`, `workflow-core` |
| `token-broker-external-azure` | `token-broker-client`, `workflow-core` |

The external testkit is additionally a test-only edge for the five adapters.
AWS Secrets Manager, GCP Secret Manager, and Azure Key Vault Secrets SDKs are
owned only by their matching external cloud package and must be optional peers
with optional peer metadata. Client, runtime, testkit, OIDC, and Vault own none
of those SDKs.

The P10 positive matrix has one public-root fixture per external package.
Negative fixtures cover, for every external package, runtime/provider/storage,
broker-only storage, KMS, broker-app, and cross-adapter imports plus vendor-SDK
misownership. Six package-deep-path fixtures reject source, dist, and private
paths, while platform-backend and execution-worker fixtures reject adapter
implementation paths from composition surfaces. Manifest fixtures reject
forbidden internal edges, client/runtime/testkit cloud SDKs, missing or
unconditional optional peers, wrong cloud ownership, and non-closed exports.

An exact source fixture listed in `expected-failures.json` is never an expected
success. Negative fixtures MUST NOT be skipped, xfailed, ignored by a broad
pattern, or converted to a passing case. Timeouts and killed tool processes are
test failures.
