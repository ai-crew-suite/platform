# Capability Adapter

This package owns governed capability execution and safe HTTP egress. Its export map is root-only (`@ai-crew-suite/capability-adapter`); token-broker RPC is owned by `@ai-crew-suite/token-broker-client`, and custody, provider, KMS, and broker-server implementations are intentionally absent.

The package consumes public `workflow-core` credential contracts and the client package root. `SecretEnvelope` opening is confined to safe-execution egress and never returns the carrier.

**Designed-For Regulated Deployments.** Operators remain responsible for destination policy, workload identity, infrastructure placement, and upstream retention. This wording is not a SOC 2, HIPAA, or FINRA certification claim.
