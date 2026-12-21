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

An exact source fixture listed in `expected-failures.json` is never an expected
success. Negative fixtures MUST NOT be skipped, xfailed, ignored by a broad
pattern, or converted to a passing case. Timeouts and killed tool processes are
test failures.
