# Token Broker KMS Test Kit

`@ai-crew-suite/token-broker-kms-testkit` provides test-only KMS behavior over the runtime key-protection contract. It has a closed root export and is not a custody composition owner.

It supports envelope, concurrency, expiry, and denial tests without placing real key material in fixtures.

**Designed-For Regulated Deployments.** The test kit does not claim FIPS validation, HSM custody, key availability, or production certification.
