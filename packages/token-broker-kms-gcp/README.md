# GCP KMS Broker Adapter

`@ai-crew-suite/token-broker-kms-gcp` implements the runtime key-protection contract with GCP KMS. `apps/token-broker` is its only production composition root.

Operators own project, location, key ring/key/version, regional endpoint, workload identity, FIPS-capability requirements, availability, and retention. Startup diagnostics identify the key/provider/version/algorithm field without printing material.

**Designed-For Regulated Deployments.** Regional software routing does not substitute for deployment residency or contractual assurance.
