# Token Broker Application

`@ai-crew-suite/token-broker` is the isolated composition root for the broker runtime, providers, KMS adapters, PostgreSQL custody store, HTTP routes, and admin lifecycle. It is the sole production consumer of `@ai-crew-suite/storage-postgres/broker`; custody migrations remain in `apps/token-broker/migrations/`.

## Startup and readiness

Direct local startup binds `127.0.0.1:7010` unless `TOKEN_BROKER_PORT` is set. Container startup requires `TOKEN_BROKER_CONTAINER=true` before accepting the explicit `TOKEN_BROKER_HOST=0.0.0.0`; the Compose profile binds internal port 8085.

`/healthz` and `/readyz` return 200 only after at least one usable `ProviderInstanceConfig`, database/role preflight, KMS startup probe, and immutable runtime composition. The secret-free non-ready/ready shape is:

```json
{"status":"ready","broker":"b2","workerPolling":false,"providerInstanceCount":1}
```

An empty provider registry returns 503 with `status: "not_ready"`. The listener is not created by `startTokenBroker` until preflight is complete.

## Local container

Build from the repository root:

```sh
yarn workspace @ai-crew-suite/token-broker container:build
docker compose --profile broker config
docker compose --profile broker up --wait
```

Or use `yarn broker:dev-up`. The broker profile is internal-only, publishes no host port, drops all Linux capabilities, uses `no-new-privileges`, runs as numeric UID/GID 65532, has a read-only root filesystem, and contains no shell. The image uses a Node probe at `/readyz`.

The Compose KMS/provider values are deterministic **local-development-only** placeholders and are rejected from production KMS selection unless the explicit container-development flag is present. No real OAuth, client, database, or private-key secret is mounted.

## PostgreSQL and service seeding

Apply storage migrations separately from `apps/token-broker/migrations/`. Supply three explicit, role-exact references and run:

```sh
yarn broker:db-preflight
```

The preflight validates storage-only and custody modes, forced RLS, migration ledger entries, exact `app_runtime`/`token_broker` grants, role attributes, and inherited privileges. Missing roles, relations, grants, and migrations identify the repair migration. URLs and passwords are never printed.

Seed manifests use `kind: "envVar"` or `kind: "secretFile"` as shown under `examples/`. Obsolete spellings and inline values are rejected.

## Diagnostics and operations

- Missing SDK peer diagnostics contain the exact package and install command.
- Invalid KMS diagnostics identify the key/provider/version/algorithm field and preflight action without key material.
- Database diagnostics identify the role, relation, grant direction, and `yarn broker:db-preflight`.

See the KEK/rewrap/DR and audit-HMAC rotation runbooks and the operations/compliance guide. Live-row deletion is not a representation of recoverable-copy or upstream-grant deletion.

**Designed-For Regulated Deployments.** This implementation is not a SOC 2, HIPAA, or FINRA certification claim. FIPS-capable KMS/HSM operation, key administration, availability, BAAs/DPAs, WORM/SIEM, retention, infrastructure residency, PITR, and upstream deletion remain operator responsibilities.
