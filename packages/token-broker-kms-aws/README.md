# AWS KMS Broker Adapter

`@ai-crew-suite/token-broker-kms-aws` implements the runtime key-protection contract with AWS KMS and is composed only by `apps/token-broker`. It does not own external Secrets Manager SDKs.

Operators configure key IDs/versions, approved algorithms, endpoint/region policy, workload identity, and key availability. Startup rejects invalid key configuration without echoing key material.

**Designed-For Regulated Deployments.** FIPS-capable AWS KMS operation, key administration, retention, and availability are operator responsibilities and are not certification claims.
