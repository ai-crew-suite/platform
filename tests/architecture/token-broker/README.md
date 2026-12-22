# Token Broker Boundary Fixtures

These fixtures permanently enforce the terminal package graph. They are not transition exemptions.

- `capability-adapter` has root-only exports and depends only on its capability, client, and workflow public surfaces. It has no runtime/provider ownership and the `/broker` subpath is forbidden.
- `workflow-core` owns consumer contracts and `SecretEnvelope`; it cannot expose broker-runtime custody/KMS/storage types.
- `token-broker-client` owns the wire lease and external-broker ports. It does not export the secret-envelope consumer.
- `token-broker-runtime`, `token-broker-providers`, and each KMS adapter retain only the approved final DAG.
- `@ai-crew-suite/storage-postgres/broker` is the ADR-022 broker-app-only entrypoint. The package root remains general storage; custody migrations remain in `apps/token-broker/migrations/`.
- `consumeSecretEnvelope` has exactly two production consumers: capability safe egress and broker wire-lease serialization.

Positive fixtures prove the allowed roots for client, runtime, provider, KMS, external, storage, worker, platform, and broker composition. `valid/capability-imports-client-and-workflow.ts` records the capability-adapter final edge.

Every file under `forbidden-imports/` and `forbidden-deep-paths/` is a permanent negative gate. It must fail for the exact named ESLint and dependency-cruiser rules in `expected-failures.json`. Every `forbidden-manifests/` directory must fail the closed-export and dependency checker. There are no P0–P10 transition exemptions, no skip/xfail/timeout allowance, and no broad ignore.

AWS, GCP, Azure, and Azure identity SDK ownership remains package-exact. Broker storage remains an exact permanent allowlist rather than a compatibility exception.
