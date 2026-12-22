# Token Broker Runtime

`@ai-crew-suite/token-broker-runtime` is the permanent broker-private owner of credential stores, provider-instance validation, dispatch, KMS contracts, envelope validation, lifecycle contracts, and bounded concurrency. It depends on `workflow-core` only and exposes a closed root export.

The runtime never owns an external SDK, Express server, PostgreSQL implementation, or broker application. Composition belongs only in `apps/token-broker`.

Supported modes remain `kms-envelope-custody`, `external-broker`, and `ephemeral-interactive`.

**Designed-For Regulated Deployments.** KMS administration, availability, FIPS capability, and regional infrastructure are operator-owned deployment responsibilities, not runtime certification claims.
