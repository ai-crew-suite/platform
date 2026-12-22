# External Vault Broker Adapter

`@ai-crew-suite/token-broker-external-vault` owns Vault KV v2 and dynamic-secret transports over the public client/workflow roots. It accepts closed configuration, pins namespace/path/account/destination bindings, and never exports custody or KMS implementation details.

Configuration and transport tests assert the externally observable grant while retaining envelope redaction. Install and configure the operator-approved Vault client and workload identity; the adapter reports missing peers with focused install guidance.

**Designed-For Regulated Deployments.** Vault availability, retention, revocation, and infrastructure assurances remain operator responsibilities, with no certification claim.
