# PostgreSQL Storage

The root `@ai-crew-suite/storage-postgres` package owns general application persistence and the canonical OAuth consent-ID operations. `@ai-crew-suite/storage-postgres/broker` remains the ADR-022 broker-only custody entrypoint and is consumed only by `apps/token-broker`.

Root migrations own the application schema. Broker-only custody migrations remain in `apps/token-broker/migrations/` and add encrypted payload, generation-fence, refresh-lease, revocation, and admin lifecycle grants.

The two runtime roles are isolated: `app_runtime` cannot access custody tables; `token_broker` has the exact audited custody matrix, forced RLS, and no inherited or privileged bypass role. Run `yarn broker:db-preflight` with explicit role references before deployment.

**Designed-For Regulated Deployments.** Deleting live rows is not a statement of recoverable-copy or upstream-grant deletion, and this wording does not claim SOC 2, HIPAA, or FINRA certification.
