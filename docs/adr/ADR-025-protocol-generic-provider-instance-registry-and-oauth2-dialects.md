# ADR-025: Protocol-Generic Provider Instance Registry and Declarative OAuth 2.0 Dialects

- **Status:** Accepted
- **Date:** 2026-12-18
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** ADR-007; ADR-011; ADR-015; ADR-021; ADR-024
- **Dependent REQ IDs:** REQ-400, REQ-417, REQ-430, REQ-432, REQ-435, REQ-438, REQ-440
- **Supersedes:** None

## Context

Credential exchange and capability execution must support many independent deployments of the same external vendor. Enterprises routinely run multiple isolated instances of the same vendor, for example `github.com` alongside GitHub Enterprise Server, or multiple independent Atlassian Cloud sites. Each instance has distinct HTTPS endpoints, allowed API origins, OAuth application credentials, and `clientSecret` values. Keying broker adapters only by a vendor `providerId` such as `'github'` or `'atlassian'` therefore confuses one protocol implementation with a specific operator deployment and cannot represent isolated enterprise configurations safely.

Hardcoding vendor union types such as `'github' | 'atlassian'` in core contracts creates a second, independent bottleneck. External capability drivers, especially drivers shipped in external `drivers` packages, must change and open pull requests against core packages whenever they need to add another OAuth 2.0 SaaS tool or provider variation. The registry and protocol contracts must instead remain vendor-neutral and extensible through configuration and registered adapters.

The initial codebase also blurred three orthogonal architectural layers:

1. **Capability Drivers:** product API execution in `execution-worker`, such as GitHub repository operations or Atlassian issue operations.
2. **OAuth 2.0 Protocol Dialects:** stateless OAuth HTTP adapters that construct authorization URLs, exchange authorization codes, rotate refresh tokens, and revoke grants in `token-broker-providers`.
3. **Custody & KMS Providers:** DEK wrapping, Vault/KMS integration, encrypted credential storage, and key management in `token-broker-runtime` or `external-broker`.

These layers must not be conflated. Capability drivers execute external product APIs but do not own OAuth exchanges or secrets. OAuth 2.0 protocol implementations exchange credentials but do not custody refresh tokens or wrap DEKs. Custody and KMS implementations protect and store credentials but do not become SaaS protocol targets. GitHub, Atlassian, Slack, and similar SaaS systems are downstream OAuth2 protocol targets, never KMS/vault providers.

## Decision

### 1. Three-Layer Architectural Separation

AI Crew Suite shall maintain three strictly isolated responsibilities:

- **Capability Drivers** run in `execution-worker` and implement product API operations. They consume short-lived, destination-bound credentials and never hold `clientSecret`, private keys, refresh tokens, or KMS credentials. They declare an authentication protocol and dialect identifier for broker routing.
- **OAuth 2.0 Protocol Dialects** run in stateless HTTP adapters in `token-broker-providers`. They implement OAuth authorization, code exchange, refresh, and revocation according to a declarative dialect configuration. They never persist refresh tokens or own custody.
- **Custody/KMS Providers** implement `KeyProtectionProvider` and `CredentialStore` behavior in `token-broker-runtime` or `external-broker`. They wrap DEKs, custody refresh-token payloads, coordinate refresh fences, and expose provider-neutral revocation and audit behavior. Custody providers never contain SaaS OAuth dialect definitions as a vendor-identity abstraction.

### 2. Two-Layer `ProviderInstanceRegistry`

Core shall separate the operator-configured deployment instance from the protocol adapter:

- `providerInstanceId` identifies one configured deployment instance, for example `'github-cloud'`, `'github-enterprise-prod'`, or `'atlassian-eng'`.
- `providerType` identifies the protocol or integration category, for example `'oauth2'`, `'client-credentials'`, or `'custom'`.

At startup, `apps/token-broker` shall load and freeze a validated `ProviderInstanceConfig` catalog. Each entry pins:

- `providerInstanceId`
- `providerType`
- HTTPS `authorizationUrl`, `tokenUrl`, and `revocationUrl` endpoints
- `allowedApiOrigins`
- `clientId`
- broker-only `clientSecret`
- declarative `OAuth2DialectConfig`

Callers, workflow inputs, capability-driver runtime configuration, and external tool manifests shall not supply or override OAuth endpoint URLs. `TokenBrokerEngine` shall validate `intent.providerInstanceId` and `intent.destinationOrigin` against the frozen catalog and shall fail closed for unknown, disabled, mismatched, or disallowed instances. The same catalog shall also pin the operator-approved API destinations for which a short-lived access token may be used.

### 3. Declarative OAuth 2.0 Dialect Presets and Overrides

Core shall contain no vendor-specific `providerType` union. A configurable `OAuth2BrokerProvider`, together with the matching client-side `OAuth2AuthorizationBuilder` in `token-broker-client`, shall support OAuth 2.0 variations through named `oauth2Dialect` preset strings plus explicit override fields.

The supported presets are:

- `'rfc6749-standard'` (default): form-encoded body client authentication with `tokenAuthMethod: 'body'`, space-delimited scopes, top-level `access_token` / `refresh_token` fields, and standard RFC 7009 revocation.
- `'json-basic-auth'`: sends `Accept: application/json` during token exchange and uses HTTP Basic client authentication with `tokenAuthMethod: 'basic'` and `revocationAuthMethod: 'basic'`; supports comma-delimited scopes through `scopeDelimiter: ','`.
- `'rotating-refresh-discovery'`: performs standard token exchange with mandatory single-use refresh-token rotation and a post-exchange `accountDiscovery` endpoint lookup using `path`, `idPath`, and `matchUrlField` to resolve canonical tenant or cloud account IDs.
- `'nested-user-token'`: extracts OAuth values through dot-path token fields in `tokenPaths: { accessToken, refreshToken, expiresIn, scope }`, supporting providers that nest user tokens in wrapper objects such as `authed_user.access_token`.

Explicit overrides may compose hybrid dialect behavior without broker code changes:

- `tokenAuthMethod`
- `revocationAuthMethod`
- `acceptJson`
- `scopeDelimiter`
- `pkce`
- `tokenPaths`
- `accountDiscovery`

Preset defaults shall remain immutable within a registry version. A configuration may override individual fields, but the frozen catalog shall validate effective values at startup. Unknown dialect names, conflicting auth methods, unsafe endpoint schemes, and invalid dot-path or account-discovery definitions shall reject startup rather than fail during untrusted workflow execution.

### 4. Non-OAuth2 Escape Hatch

For protocols outside OAuth 2.0, capability drivers in `execution-worker` shall never hold secrets or execute custom token exchange. A driver manifest shall declare `authProtocol: 'custom'` and a `dialectId` string.

The operator shall register a matching `BrokerCredentialProvider` inside `apps/token-broker`'s `ProviderRegistry`, or shall configure an `external-broker` implementation that provides the same provider-instance contract. The custom provider is broker-owned and may implement exchanges such as GitHub App RSA-JWT installation tokens or proprietary enterprise token exchange without widening core vendor unions or adding vendor logic to capability workers.

## Alternatives Considered

1. **Hardcoded Vendor `providerType` Unions (`'github' | 'atlassian' | ...`)** — Rejected because every additional vendor becomes a core contract change, couples core packages to provider SDK choices and exchange quirks, and forces external drivers to open core-package pull requests.
2. **Executing Custom Token Exchange Inside Worker Capability Drivers** — Rejected because `execution-worker` would receive or retain `clientSecret`, private keys, or refresh tokens, violating the custody boundaries established by `ADR-015`, `ADR-021`, and `ADR-024`.
3. **Caller-Supplied OAuth Endpoint URLs** — Rejected because workflow input or driver-supplied URLs enable SSRF and credential exfiltration, including redirection of `clientSecret` or refresh-token exchange traffic to an arbitrary host.

## Consequences

- **`workflow-core`:** credential intents remain provider-agnostic and shall carry a deployment `providerInstanceId`, standing, principal/tenant identity, and destination origin. Core contracts shall not expose OAuth authorization URLs or vendor union types.
- **`token-broker-client`:** HTTP clients shall rehydrate short-lived token responses without serializing secrets into workflow state. `OAuth2AuthorizationBuilder` shall derive authorization requests only from a frozen, validated catalog; it shall never accept runtime endpoint URLs from workflow input or external drivers.
- **`token-broker-runtime`:** `TokenBrokerEngine` and custody implementations shall validate provider-instance catalog entries and fail closed on unknown or disabled instances. Refresh and revocation logic shall remain separate from protocol dialect definitions.
- **`token-broker-providers`:** OAuth 2.0 exchanges shall be stateless protocol adapters selected by `providerType: 'oauth2'` and configured by `OAuth2DialectConfig`. Vendor-specific behavior belongs behind named dialect presets or explicit declarative overrides, not new core unions or provider switches.
- **`apps/token-broker`:** startup shall load, validate, and freeze the `ProviderInstanceConfig` catalog and provider registry. Composition roots shall register the built-in OAuth2 provider and optional custom providers. Configuration or dialect validation failure shall prevent startup.
- **External capability manifests and drivers:** external driver packages may declare provider instances and `authProtocol` without modifying core source. OAuth2 targets may use the protocol-generic OAuth2 provider; non-OAuth2 targets shall use `authProtocol: 'custom'` plus a broker-side `dialectId` implementation.
- **Security:** unknown instance IDs, disabled instances, HTTP endpoints, caller-supplied endpoint overrides, and destination-origin mismatches shall fail before a credential is exchanged or emitted. Catalog pinning removes SSRF and credential-exfiltration configuration from workflow and worker control paths.
- **Operations:** adding a second instance of an existing vendor is primarily a validated configuration operation. Adding a new OAuth2 dialect or SaaS protocol requires a provider-side preset or explicit override, while custom protocols require a broker registration and conformance tests.
- **Compatibility:** this decision narrows existing vendor-specific code without changing the short-lived access-token, custody, delegation, or destination-bound secret-envelope boundaries of `ADR-015`, `ADR-021`, and `ADR-024`.

## Sources

- `TOKEN_BROKER_ANALYSIS.md` — provider-neutral broker responsibilities and split between public clients and broker-only exchange/custody code
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — governed capability registration and execution
- `docs/adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md` — trusted driver and plugin execution boundary
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — broker custody and pluggable credential exchange
- `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md` — tenant/principal identity and destination-bound credential delegation
- `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md` — short-lived raw access token wire grants and secret-envelope isolation
