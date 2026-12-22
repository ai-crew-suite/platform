# External OIDC Broker Adapter

`@ai-crew-suite/token-broker-external-oidc` owns an external RFC 8693/OIDC adapter over the public client and workflow-core roots. Its package root is the only export; runtime, custody, KMS, and storage packages are forbidden.

The adapter validates exact origin, issuer, token endpoint, lifetime, and public denial behavior. Raw secret carriers remain redacted outside capability-adapter egress.

**Designed-For Regulated Deployments.** Issuer and origin controls are routing boundaries, not proof of infrastructure region or contractual compliance.
