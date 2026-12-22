# Workflow Core

`@ai-crew-suite/workflow-core` owns portable workflow contracts, `TokenBroker`, `CredentialIntent`, `CredentialLease`, `SecretEnvelope`, `CustodyMode`, redaction, denial, revocation, and non-secret OAuth callback contracts.

The credential carrier is created with a typed `SecretEnvelopeSecret`. `consumeSecretEnvelope` is exported only here. It is origin- and expiry-bound and may be consumed only by capability egress and broker wire serialization. Runtime storage, key-protection, provider, and external-broker ports are not owned by this package.

Supported custody modes are exactly `kms-envelope-custody`, `external-broker`, and `ephemeral-interactive`.

**Designed-For Regulated Deployments.** Software controls do not certify infrastructure or claim SOC 2, HIPAA, or FINRA certification.
