# Platform Plugin

The platform frontend presents public connection, standing, reauthentication, and broker status contracts. It never receives token values, broker runtime/KMS/storage contracts, or custody implementation details.

Implemented status values distinguish local, external, and ephemeral-interactive custody modes and whether binding, management, and consent capabilities are available. Unsupported external operations return the closed `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` behavior.

Exact-origin UI and route policy is a software boundary; it does not prove infrastructure placement, sovereign data residency, upstream deletion, or contractual coverage.

**Designed-For Regulated Deployments.** This plugin is not a SOC 2, HIPAA, or FINRA certification representation.
