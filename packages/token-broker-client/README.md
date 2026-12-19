# `@ai-crew-suite/token-broker-client`

Client-side credential acquisition, connection lookup, re-authentication verification, OAuth 2.0 authorization URL construction, and external broker / secret-store adapters for AI Crew Suite (`plugins/platform-backend`, `apps/execution-worker`, and `@ai-crew-suite/capability-adapter`).

## Security & Trust Boundary

- Zero Custody Surface: This package never holds OAuth clientSecret values, private signing keys, refresh tokens, KEKs / DEKs, or PostgreSQL `credential_payloads` access.
- In-Memory SecretEnvelope Rehydration: Short-lived access tokens returned over authenticated internal transport (mTLS or signed workload auth) are hydrated into non-enumerable, non-serializable `SecretEnvelope` instances (`toJSON()`, `toString()`, and `util.inspect.custom` return `[REDACTED:SECRET_ENVELOPE]`) restricted exclusively to trusted `kind: 'http'` capability drivers.
- Fail-Closed Transport: Enforces `https://` for non-loopback endpoints, disables HTTP redirects (`redirect: 'error'`), merges caller and timeout `AbortSignals`, and never falls back from `standing: 'user'` to `standing: 'service'`.

## Deployment Modes

`@ai-crew-suite/token-broker-client` insulates platform-backend and execution-worker from how credentials are stored or minted behind the scenes:

| Mode (`aiCrewSuite.tokenBroker.mode`)                        | Does `apps/token-broker` Run?                                | Where Refresh Tokens & Secrets Live                          | Which Interface & Config Is Used                             |
| ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **`kms-envelope-custody`(Local dev & self-hosted OAuth custody)** | **Yes** (`apps/token-broker` runs as an isolated daemon)     | Encrypted in PostgreSQL `credential_payloads`, wrapped by a KEK (`local-node`, `vault-transit`, `aws-kms`, `gcp-kms`, or `azure-keyvault` configured on `apps/token-broker`) | Built-in HTTP RPC clients (`HttpTokenBrokerClient`, `ConnectionLookupClient`, `ReauthVerificationClient`, `OAuthCallbackExchangeClient`) pointed at `aiCrewSuite.tokenBroker.baseUrl`. |
| **`external-broker` (Enterprise IdP or Secret Manager)**     | **No** (`apps/token-broker` and `credential_payloads` are **omitted**) | Inside the enterprise's own IdP (Keycloak, Entra ID, Okta) or Secret Manager (Vault KV, AWS Secrets Manager, GCP Secret Manager, Azure Key Vault Secrets) | Pluggable `ExternalSecretResolver` / `TokenBroker` client adapters configured via `aiCrewSuite.tokenBroker.externalProvider` (or custom extension seams) on `platform-backend` and `execution-worker`. |

### Why There Are Three Operational Setups

When you run `apps/token-broker` and store OAuth refresh tokens in PostgreSQL (`credential_payloads`), each refresh token is encrypted with a **Data Encryption Key (DEK)**, which in turn is wrapped by a **Key Encryption Key (KEK)**. That produces three practical deployment setups:

1. **Setup 1 — Local Development (`kms-envelope-custody` + `local-node` KEK):**
   - Everything stays inside your local container and PostgreSQL instance. The master KEK comes from a local environment variable (`LocalNodeCryptoKeyProvider`) with zero cloud dependencies. *(Forbidden when `regulatedMode: true`.)*
2. **Setup 2 — Regulated Self-Hosted Custody (`kms-envelope-custody` + Cloud KMS / Vault Transit KEK):**
   - Enterprises that want user-delegated OAuth refresh rotation (which AWS Secrets Manager and GCP Secret Manager cannot execute on their own, as they only store static strings rather than running GitHub/Atlassian OAuth refresh loops) **and** whose InfoSec policies forbid storing raw master keys in container environment variables run `apps/token-broker` + PostgreSQL `credential_payloads` for OAuth refresh cycles while calling **AWS KMS**, **GCP Cloud KMS**, **Azure Key Vault Keys**, or **Vault/OpenBao Transit** purely to wrap/unwrap DEKs.
3. **Setup 3 — External Broker (`external-broker` mode — no `apps/token-broker`):**
   - Enterprises that already have an external system resolving credentials directly (Keycloak/Entra ID/Okta RFC 8693 token exchange, Vault KV/Dynamic Secrets, or AWS/GCP/Azure Secret Managers for organization service tokens) omit `apps/token-broker` and `credential_payloads` completely.

## Built-In external-broker Adapters (`src/external/`)

When running in `mode: 'external-broker'`, `@ai-crew-suite/token-broker-client` supports five built-in adapters without requiring `apps/token-broker`:

- `oidc-rfc8693` (`OidcTokenExchangeBrokerClient`): Standard OAuth 2.0 / RFC 8693 Token Exchange and Client Credentials (covering Keycloak, Microsoft Entra ID, Okta, Ping Identity, and Authentik).
- `vault-kv` (`VaultKvExternalSecretResolver`): Lightweight HTTP client for HashiCorp Vault and OpenBao KV v2 and dynamic secrets engines.
- `aws-secrets-manager` (`AwsSecretsManagerResolver`): Resolves pinned secrets via AWS workload identity (`@aws-sdk/client-secrets-manager` optional peer dependency).
- `gcp-secret-manager` (`GcpSecretManagerResolver`): Resolves pinned secret versions via GCP Workload Identity (`@google-cloud/secret-manager optional peer dependency`).
- `azure-keyvault-secrets` (`AzureKeyVaultSecretResolver`): Resolves secrets via Azure Managed Identity (`@azure/keyvault-secrets` optional peer dependency).

## Custom Extension Seams (`ADR-026`)

Organizations integrating an unsupported vault, HSM, or internal token broker (for example, CyberArk Conjur, Doppler, or an internal STS) do **not** need to fork or open pull requests against core packages.

### Recommended Package Structure

1. **Publish a shared, framework-agnostic npm package** (e.g., `@acme/token-broker-cyberark`) that depends only on `@ai-crew-suite/token-broker-client` and implements `ExternalSecretResolver` (or `TokenBroker`). Keeping it free of `@backstage/*` dependencies allows both Backstage and the Temporal worker to import the exact same client package.
2. *(Optional)* If you want Backstage's New Backend System to discover it automatically, wrap that shared package in a thin Backstage backend module (`@acme/plugin-ai-crew-suite-backend-module-cyberark`).

### Wiring Both Runtime Processes (`platform-backend` + `execution-worker`)

Because Backstage (`platform-backend`) performs connection lookups/re-auth checks and the Temporal worker (`execution-worker`) acquires short-lived tokens during capability execution, **you must register your custom client in both processes**:

1. **Backstage Backend (`packages/backend/src/index.ts`):**
   Register a thin Backstage backend module against `tokenBrokerClientExtensionPoint` (exported by `@ai-crew-suite/plugin-platform-backend`):

   ```typescript
   import { createBackendModule } from '@backstage/backend-plugin-api';
   import { tokenBrokerClientExtensionPoint } from '@ai-crew-suite/plugin-platform-backend';
   import { CyberArkTokenBrokerClient } from '@acme/token-broker-cyberark';
   
   export const cyberArkBrokerModule = createBackendModule({
     pluginId: 'ai-crew-suite',
     moduleId: 'cyberark-broker',
     register(reg) {
       reg.registerInit({
         deps: { broker: tokenBrokerClientExtensionPoint },
         async init({ broker }) {
           broker.setClient(new CyberArkTokenBrokerClient(/* config */));
         },
       });
     },
   });
   ```

2. **Execution Worker (`packages/ai-worker/src/index.ts`):**
   Pass the exact same client implementation into your thin worker shell (`RFC-401`):

   ```typescript
   import { createExecutionWorker } from '@ai-crew-suite/execution-worker';
   import { CyberArkTokenBrokerClient } from '@acme/token-broker-cyberark';
   
   const worker = createExecutionWorker({
     tokenBroker: new CyberArkTokenBrokerClient(/* config */),
   });
   ```

## OAuth Post-Connect Redirect Allowlist (`postConnectRedirectUri`)

During user-delegated OAuth connection flows (`ADR-027`), callers of `GET /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` can supply an optional `postConnectRedirectUri` telling Backstage where to return the user's browser once `/oauth/callback` completes.

To prevent open-redirect phishing attacks—where a crafted authorization link bounces an authenticated user to an untrusted external site after OAuth completes—both `/oauth/start` and `/oauth/callback` enforce a strict allowlist on `postConnectRedirectUri`:

1. **Single-Slash Relative Paths (Always Allowed):** Relative paths within Backstage (for example, `/ai-crew-suite/runs/123`). Protocol-relative paths (`//...`), backslash variants (`/\...`), and control characters are always rejected.
2. **Configured Backstage Origin (Always Allowed):** Full URLs whose origin strictly matches `app.baseUrl` in `app-config.yaml`.
3. **Loopback CLI Listeners (Toggleable):** `http://127.0.0.1:<port>/...` and `http://localhost:<port>/...` (requiring an explicit numeric port) for local CLI authentication loops. Controlled by `aiCrewSuite.tokenBroker.allowLoopbackPostConnectRedirect`—defaults to `true` in standard deployments and automatically defaults to `false` when `aiCrewSuite.compliance.regulatedMode: true` so InfoSec teams can block local port redirects on developer workstations.
4. **Operator-Pinned Enterprise Origins (Opt-In):** Exact `https://` origins explicitly configured in `aiCrewSuite.tokenBroker.allowedPostConnectOrigins` (wildcards such as `*` are rejected at startup).

### Common Enterprise Configuration Scenarios

- **Separate Corporate Portal or Multi-Domain Backstage:** If your organization embeds Backstage behind a corporate portal or vanity domain (for example, `https://portal.acme.com` redirecting to Backstage at `https://backstage.acme.com`) or routes users to a ChatOps confirmation page (`https://chatops.acme.com`), add those exact origins to `allowedPostConnectOrigins`:

  ```yaml
  aiCrewSuite:
    tokenBroker:
      allowedPostConnectOrigins:
        - https://portal.acme.com
        - https://chatops.acme.com
  ```

- **Desktop Applications & IDE Extensions:** Per RFC 8252, modern desktop apps and IDE extensions (such as VS Code or JetBrains plugins) should use an ephemeral loopback HTTP listener (`http://127.0.0.1:<port>/callback`) rather than custom URI schemes (`vscode://...`), which are rejected by the allowlist. If your environment runs with `regulatedMode: true` and approves IDE/CLI loopback auth, set `allowLoopbackPostConnectRedirect: true` explicitly.
