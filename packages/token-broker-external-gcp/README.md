# External GCP Broker Adapter

`@ai-crew-suite/token-broker-external-gcp` owns the GCP Secret Manager SDK peer. It accepts canonical `sdkLoader` and `GcpExternalBrokerOptions`; `loadSdk` and the old bundle-options alias are rejected.

Project, location, region, resource, endpoint, account, and destination bindings are closed before peer loading. The adapter records only externally observable redaction and transport results.

**Designed-For Regulated Deployments.** Routing ceilings do not prove Google Cloud placement, residency, DPAs, upstream retention, or FIPS-capable operation; those controls are operator obligations.
