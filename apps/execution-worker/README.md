# Execution Worker

The execution worker owns capability/client composition and never imports broker runtime, provider, KMS, custody storage, or broker application code. It composes `@ai-crew-suite/capability-adapter` and `@ai-crew-suite/token-broker-client` public roots.

For the optional internal broker profile, both platform and worker examples resolve:

```text
http://token-broker:8085
allowInsecureHttpInDev: true
```

This HTTP exception is only for the internal Compose development network. Production transport requires the configured HTTPS/workload-identity policy.

**Designed-For Regulated Deployments.** Worker redaction and policy binding do not attest to broker infrastructure placement, key custody, WORM retention, or certification status.
