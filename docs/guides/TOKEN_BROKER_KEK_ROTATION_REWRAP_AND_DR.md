# Token Broker KEK Rotation, Rewrap, and Disaster Recovery

This is the implemented runbook. It is not a planned-endpoint description.

## Rotation preconditions

1. Activate the new provider key/version in the operator HSM/KMS.
2. Verify the configured `providerId`, `kekId`, `kekVersion`, and approved wrap algorithm through `TOKEN_BROKER_KMS_PROVIDER` and provider-specific startup configuration.
3. Keep every historical version needed by PostgreSQL PITR in `knownKekVersions`.
4. Start the broker and require the startup KEK probe to pass. Unavailable, disabled, or scheduled-for-deletion keys fail closed; the startup configuration must never enable a historical unsafe key.
5. Confirm `/readyz` is 200 with a nonzero `providerInstanceCount`.

## Implemented rewrap route

Authenticated operator request:

```text
POST /internal/v1/admin/credentials/rewrap
```

Exact closed request fields:

```json
{
  "tenantRef": "tenant:example",
  "reason": "KEK rotation change ticket",
  "ticketRef": "P11-1234",
  "approverOperatorId": "operator:approver",
  "approvalArtifact": "<signed-approval-artifact>",
  "activeKekId": "key-id",
  "activeKekVersion": "v2",
  "batchSize": 100
}
```

`batchSize` is optional and bounded by broker startup policy. The exact 200 response is:

```json
{
  "rewrappedCount": 100,
  "remainingDeprecatedReferences": 0,
  "hasMore": false,
  "safeToDeleteAfterUtc": "2031-01-01T00:00:00.000Z"
}
```

Every invocation selects a bounded candidate batch, validates the complete canonical AAD context, rewraps only wrapped-key metadata, and compare-and-swaps on exact tenant, connection, generation, payload ciphertext, IV, tag, and old wrapped-key identity. Repeating a batch is idempotent; conflicts and partial completion converge by invoking the route again.

Do not schedule deletion while `remainingDeprecatedReferences` is nonzero or `hasMore` is true. When the count is zero and the KMS reference evidence is empty, use `safeToDeleteAfterUtc` only after it is aligned with the operator PostgreSQL PITR retention window.

## PITR and recovery drill

1. Restore a cloned PostgreSQL PITR point without routing production traffic to it.
2. Keep the historical KEK version available in the HSM/KMS through the restore horizon.
3. Run `yarn broker:db-preflight` with explicit role references and verify forced RLS and grants.
4. Exercise encrypted read, tenant isolation, refresh generation fencing, canonical rewrap convergence, revocation, and offboarding against the clone.
5. Repeat rotation on the clone and prove `remainingDeprecatedReferences: 0`.
6. Capture migration ledger, role snapshot, key health evidence, route response, audit record, PITR point, and `safeToDeleteAfterUtc`.

Align the PITR retention window and KMS key-version retention. A restored database may require an older key; never disable retention merely to complete a rotation.

## Rollback and outage behavior

- New writes remain bound to the configured active version.
- A failed or partial KMS batch leaves old rows valid and recoverable.
- Stop a rotation when KMS is unavailable or a key is disabled/scheduled for deletion.
- Roll back application configuration only to a key version still enabled and approved for the historical recovery horizon.
- Do not enable an unsafe historical key to make a restore pass. Recover by correcting PITR/key-retention alignment or selecting a valid authorized restore point.

This route and response are covered by the P11 admin-route and PostgreSQL tests. Deleting a key does not erase recoverable database copies.

**Designed-For Regulated Deployments.** HSM/KMS FIPS capability, key administration, availability, DR, retention, and infrastructure placement are operator responsibilities, not certification claims.
