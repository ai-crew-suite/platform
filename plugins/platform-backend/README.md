# Platform Backend Token Broker Integration

The Backstage backend owns browser/control-plane routes and public token-broker client composition. It cannot import broker runtime, providers, KMS adapters, PostgreSQL custody, or broker application internals.

Canonical `aiCrewSuite.tokenBroker` configuration requires:

- `mode`: `kms-envelope-custody`, `external-broker`, or `ephemeral-interactive`;
- local mode: canonical `baseUrl` plus `internalServiceToken`;
- external mode: `externalProvider` and a registered external bundle.

`connectionLookupUrl` is unknown and fails closed; mode is never inferred from legacy keys. Diagnostics contain no service token.

OAuth callback resolution uses a tenant/principal-scoped state hash lookup, verifies the returned hash, and then performs claim, completion, and failure by consent ID. Raw OAuth state is never persisted.

The optional broker Compose DNS is `http://token-broker:8085` with `allowInsecureHttpInDev: true`, restricted to the internal development network.

**Designed-For Regulated Deployments.** Client and routing controls do not certify hosting, residency, DPAs/BAAs, or upstream revocation.
