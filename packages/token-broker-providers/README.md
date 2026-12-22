# Token Broker Providers

`@ai-crew-suite/token-broker-providers` owns broker-provider implementations over runtime and workflow-core contracts. It has no client, application, PostgreSQL, KMS, Express, or vendor-SDK ownership.

`apps/token-broker` is the sole composition root for the provider package. Provider instances are validated at startup and an empty registry is not exchange-ready.

**Designed-For Regulated Deployments.** Provider approval, exact issuer/endpoints, upstream grants, availability, deletion, and regional placement remain operator deployment responsibilities.
