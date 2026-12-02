# Backstage Experimental Connections API

Connections separate static external-service configuration from the code that uses it. This page is the glossary for the connections framework. It defines each part of the model, then follows a lookup from configuration to the value returned to a plugin.

## Complete public type descriptor

The public `ConnectionTypeDefinition` has:

| Field                       | Meaning                                                      |
| --------------------------- | ------------------------------------------------------------ |
| `type`                      | Unique provider-specific key, such as `github`.              |
| `title`                     | Human-readable type name.                                    |
| `cardinality`               | `singleton` or `multiton`.                                   |
| `getLookupIdentity(config)` | Returns `{ key: 'host', value: string }`, or `undefined` for type-only selection. |
| `configSchema`              | Portable schema for type-specific connection fields.         |
| `authMethods`               | Array of `{ method, title, configSchema }` descriptors.      |

Each portable schema has `parse(input)` and `schema()`, the latter returning `{ schema: ... }` containing JSON Schema. The generic definition also carries **query and returned-auth types**, but these are not runtime descriptor fields. `ConnectionType` itself is the union of registered keys, while `connectionTypes` is the exported descriptor registry (`source`).

Internally, definitions may also have `matchAuth` and `validate` callbacks. They exist at runtime but **are not exposed on the public descriptor type**, so they are not supported public metadata to depend on (`implementation`).

## Configured instances are separate

Each configured connection has framework fields `type`, optional `title`, optional `match.plugins`, and an `auth` array, plus its type-specific schema fields. Each auth entry has `method`, optional `title` and optional `match.plugins`, plus method-specific fields. `match.plugins` controls visibility to plugins; it is **not a classification field**. See [`connection concepts`](https://backstage.io/docs/next/backend-system/core-services/connections/concepts/).

https://www.npmjs.com/package/@backstage/connections

## Token Exchange

The docs have a **known credential providers** section, with providers:

| Provider                            | Connection type                                              | Auth method                               | What the provider does                                       |
| ----------------------------------- | ------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------ |
| GitHub App                          | [`github`](https://backstage.io/docs/next/backend-system/core-services/connections/types/github) | `app`                                     | Exchanges the application ID and private key for an installation token and caches it for its lifetime. |
| AWS STS                             | [`aws`](https://backstage.io/docs/next/backend-system/core-services/connections/types/aws-connection), [`aws-codecommit`](https://backstage.io/docs/next/backend-system/core-services/connections/types/aws-codecommit), [`aws-s3`](https://backstage.io/docs/next/backend-system/core-services/connections/types/aws-s3) | `account` (with `roleName`), `assumeRole` | Assumes a role via STS to obtain temporary session credentials and refreshes them before expiry. |
| Azure / Entra ID client credentials | [`azure`](https://backstage.io/docs/next/backend-system/core-services/connections/types/azure), [`azure-blob-storage`](https://backstage.io/docs/next/backend-system/core-services/connections/types/azure-blob-storage) | `clientCredentials`, `aadCredential`      | Performs an OAuth 2.0 client-credentials token exchange against Entra ID. |
| Azure managed identity              | [`azure`](https://backstage.io/docs/next/backend-system/core-services/connections/types/azure) | `managedIdentity`                         | Acquires a token from the managed identity endpoint available to the running host. |
| Bitbucket Cloud OAuth               | [`bitbucket-cloud`](https://backstage.io/docs/next/backend-system/core-services/connections/types/bitbucket-cloud) | `oauth`                                   | Exchanges a client ID and secret for an OAuth 2.0 access token. |
| Google Cloud service account        | [`google-gcs`](https://backstage.io/docs/next/backend-system/core-services/connections/types/google-gcs) | `serviceAccount`                          | Signs a JWT from the service account key and exchanges it for a Google access token. |

> Some authentication methods return bootstrap material that a credential provider must exchange for a usable, short-lived credential. The table below lists the built-in methods that require this step and what the provider is responsible for.
>
> Authentication methods not listed here, such as `token`, `basic`, `pat`, `accessKey`, and `accountKey`, return credentials that are directly usable without an intermediate exchange step.

### Are those credential providers built in?

Not in `@backstage/connections` itself. The table describes **authentication methods that need a provider and what that provider must do**; it does not mean every listed provider is automatically installed or invoked.

There are existing, separate connection-backed helpers for some cases in this checkout:

- GitHub: `createGitHubCredentialsProviderFromConnection`, in `@backstage/integration/alpha`.
- AWS: `createAwsCredentialsManagerFromConnection`, for the `aws` account connection.

These are experimental and must be explicitly used by consuming code. Their existence does **not** establish that every row in the table has a connection-backed implementation. The design proposal explicitly leaves credential API design outside the connections service’s scope (`BEP`).

### Is configuration alone enough?

**Only if an installed backend plugin already supports that connection type and authentication method.** The adopter configures the endpoint and credentials; the plugin declares the type, calls `find`, and uses the returned fields to construct or configure its client. Adding configuration does not install a plugin, create a client, or migrate an existing plugin automatically.

For a directly usable token, the plugin can pass it to the external client without an exchange. Even then, the service does not check validity or refresh it. The find documentation also notes that the plugin must actually implement every method it lists as supported.

### What about other exchange flows?

If an authentication method requires exchange or refresh, the consumer needs an appropriate SDK or credential provider. That can live:

- inside a vendor-specific backend plugin, if only it needs the functionality;
- in a shared library or backend service, if multiple plugins need it;
- in a backend module when that is the appropriate extension point for a particular plugin.

A standalone plugin is **not required** by the connections design. Shared credential services are a proposed possible pattern, not an automatically provided facility. If the external platform or auth method itself is not a built-in connection type, a provider alone is insufficient: this checkout does not expose public adopter registration of new types.

## Registry Restriction

**The registry restriction applies whether or not a provider needs credential exchange.** If a provider isn’t registered, you can’t configure it as a `connections` entry or look it up through `ConnectionsService`—even if it only uses a static token.

Also, `token`, `basic`, `pat`, `accessKey`, and `accountKey` are **not universal methods** available for any provider. Each registered type defines its own allowed auth methods and schemas. For example, Datadog uses `apiKey`, while GitHub defines `token`, `app`, and `none` (`definitions`, `GitHub`).

An unregistered provider can still be used with its own plugin or app configuration and client code; it just won’t use the shared Connections service. That’s true whether the client uses a directly usable credential or implements an exchange/refresh flow. The exchange determines what the **consumer’s credential-handling code** must do, not whether the provider can be used at all. For Connections-backed configuration, the type must be in the registry, and that type must define the needed auth method.

You can’t add an unregistered value to connections[].type. The loader accepts only keys in the built-in connectionTypes registry; an unknown type is rejected as invalid configuration (validation).

What I meant by “use its own plugin or app configuration” is a separate config shape, not another entry in connections. For example, a plugin you build could define and read its own settings:

```yaml
myWorkflow:
  vectorStore:
    endpoint: https://vectors.example.com
    apiKey: ${VECTOR_API_KEY}
```

That plugin would need to implement reading those fields and creating the vector-store client. This would not be a Connections entry, and other plugins wouldn’t automatically share or look it up through ConnectionsService.

So: use connections only for registered types; use plugin-owned config for an unregistered provider, unless you contribute a new built-in type to Backstage.

### LLMs and PostgreSQL

- **LLM providers:** Conceptually, yes—shared endpoints and service credentials fit the model. But there is no OpenAI or Anthropic type in the current `registry`, and consumers would need explicit support. Model selection, prompts, token budgets, and similar application behavior belong in a higher-level client or plugin, not the connection contract.
- **Backstage’s PostgreSQL database:** Use the existing `database service` and `backend.database` configuration. It manages plugin-scoped Knex clients and pools; the connections service does not replace it, and there is no PostgreSQL connection type in the current registry.

## Vector Databases

An external vector database is conceptually a good fit for a connection: its endpoint and static authentication settings could be shared by multiple backend plugins. A plugin or shared client layer would still handle the vector database SDK, queries, indexes, embeddings, and any credential exchange.

Today, though, none of the built-in types in the registry is a vector database, and external type registration is not yet a public API. For now, use the relevant plugin’s configuration and client. Supporting one through connections would require a framework contribution and consumer adoption.

For pgvector in Backstage’s own PostgreSQL database, the existing database service is the more natural starting point. For a separate, externally managed pgvector database, treat it as an external service—but it likewise has no built-in connection type today.

## Current Connections Registry

| Connection Key (`type`) | Connection Type Symbol           | Platform / Service             | Category                |
| ----------------------- | -------------------------------- | ------------------------------ | ----------------------- |
| `argocd`                | `ArgoCdConnectionType`           | Argo CD                        | CI/CD & Deployment      |
| `aws`                   | `AwsConnectionType`              | Amazon Web Services (AWS)      | Cloud Provider          |
| `aws-codecommit`        | `AwsCodeCommitConnectionType`    | AWS CodeCommit                 | Source Control (VCS)    |
| `aws-s3`                | `AwsS3ConnectionType`            | Amazon S3                      | Object Storage          |
| `azure`                 | `AzureConnectionType`            | Microsoft Azure / Azure DevOps | Cloud & VCS             |
| `azure-blob-storage`    | `AzureBlobStorageConnectionType` | Azure Blob Storage             | Object Storage          |
| `bitbucket-cloud`       | `BitbucketCloudConnectionType`   | Bitbucket Cloud                | Source Control (VCS)    |
| `bitbucket-server`      | `BitbucketServerConnectionType`  | Bitbucket Server / Data Center | Source Control (VCS)    |
| `datadog`               | `DatadogConnectionType`          | Datadog                        | Observability           |
| `gerrit`                | `GerritConnectionType`           | Gerrit                         | Source Control (VCS)    |
| `gitea`                 | `GiteaConnectionType`            | Gitea                          | Source Control (VCS)    |
| `github`                | `GithubConnectionType`           | GitHub                         | Source Control (VCS)    |
| `gitlab`                | `GitlabConnectionType`           | GitLab                         | Source Control (VCS)    |
| `google-gcs`            | `GoogleGcsConnectionType`        | Google Cloud Storage (GCS)     | Object Storage          |
| `grafana`               | `GrafanaConnectionType`          | Grafana                        | Observability           |
| `harness`               | `HarnessConnectionType`          | Harness                        | CI/CD & Deployment      |
| `jenkins`               | `JenkinsConnectionType`          | Jenkins                        | CI/CD & Deployment      |
| `jira`                  | `JiraConnectionType`             | Jira                           | Issue Tracking          |
| `pagerduty`             | `PagerDutyConnectionType`        | PagerDuty                      | Incident Management     |
| `snyk`                  | `SnykConnectionType`             | Snyk                           | Security                |
| `sonarqube`             | `SonarqubeConnectionType`        | SonarQube                      | Code Quality & Security |