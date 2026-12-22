# External AWS Broker Adapter

`@ai-crew-suite/token-broker-external-aws` owns the AWS Secrets Manager SDK peer. It requires canonical `accountId` and `sdkLoader`; removed aliases are rejected as unknown configuration.

The adapter pins account, region, endpoint, secret mapping, destination, and workload assumptions before dispatch. `@aws-sdk/client-secrets-manager` is an optional peer; a missing peer produces package-specific install guidance.

**Designed-For Regulated Deployments.** Exact-origin and regional ceilings do not attest to AWS infrastructure placement, BAAs, upstream deletion, or FIPS-capable operation. FIPS-capable endpoints and key custody remain operator responsibilities.
