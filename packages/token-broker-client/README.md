# Token Broker Client

`@ai-crew-suite/token-broker-client` is the closed public client owner. It exposes local HTTP clients, `TokenBrokerWireLease`, external-broker ports, public OAuth provider configuration, bundle registration, and transport validation from the package root only.

Wire leases are rehydrated into redacted workflow-core envelopes. This package does not re-export the secret-opening primitive, storage custody, runtime KMS/provider internals, or broker application routes.

External cloud secrets SDKs remain optional peers of their owning external adapter. A missing peer reports the exact package and install command at startup without printing a module path or secret.

**Designed-For Regulated Deployments.** Client-origin and redaction controls cannot attest to hosting region, contractual coverage, or upstream deletion and are not a certification claim.
