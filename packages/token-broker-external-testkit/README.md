# External Broker Test Kit

`@ai-crew-suite/token-broker-external-testkit` owns the shared adapter conformance runner over public client and workflow-core roots. It verifies origin, expiry, redaction, denial, upstream dispatch, fallback prohibition, and startup metadata without opening a secret envelope.

The test kit is test-only for external adapters and never owns a cloud SDK, storage implementation, runtime provider, or secret projection helper.

**Designed-For Regulated Deployments.** Harness evidence validates software boundaries only; it does not certify upstream providers or deployed infrastructure.
