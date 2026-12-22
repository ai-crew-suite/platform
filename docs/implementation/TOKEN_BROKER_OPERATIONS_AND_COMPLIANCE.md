# Token Broker Operations and Compliance

## Regulated framing

The token broker is **Designed-For Regulated Deployments**. It supplies tested software boundaries for credential custody, routing, redaction, RLS, audit, and lifecycle controls. It does not claim SOC 2, HIPAA, or FINRA certification.

Exact-origin, issuer, account, and region ceilings are routing-boundary controls. They do not attest to infrastructure region placement, residency, contractual coverage, upstream deletion, or data-retention behavior.

## Six-layer erasure and offboarding model

Offboarding and revoke responses must be read as a six-layer lifecycle, not one deletion event:

1. **Live custody rows:** hard-delete or finalize the live `credential_payloads`, `connections`, and `oauth_consents` rows for the scoped tenant/principal after ownership and upstream checks.
2. **Upstream grant:** revoke every upstream provider grant. An unresolved or unsupported revocation remains pending and cannot be represented as finished.
3. **Access-token lifetime:** wait for short-lived access-token TTL expiry. Revocation and token expiry are separate controls.
4. **Recoverable PostgreSQL PITR copies:** retain and protect backups and recoverable PITR copies for the operator retention window. Operators must track their deletion and restore policies.
5. **Cryptographic erasure:** retire/delete historical KEK versions only after `safeToDeleteAfterUtc`, zero live references, and operator PITR/key-retention alignment. Cryptographic erasure applies only after all recoverable copies are outside the retained horizon.
6. **Non-PII audit:** retain non-PII audit records under ADR-008 for the operator evidence-retention and WORM/SIEM policy.

Live-row deletion is not complete erasure. No API response, operator action, README, or runbook may represent live deletion as complete while a PITR copy remains recoverable or an upstream grant is unrevoked/unresolved.

## Shared responsibility matrix

| Control | Software state | Operator responsibility |
| --- | --- | --- |
| RLS | **currently implemented**: forced tenant RLS and broker/app role separation | **operator-required**: migrate, monitor, and preserve role assignment |
| HSM/KMS custody | **currently implemented**: envelope-key protection ports and tested adapters | **operator-required**: provision the deployed KMS/HSM and protect its credentials |
| FIPS-capable HSM/KMS operation | **dependent on the deployed hosting/KMS/governance environment** | **operator-required**: select and validate FIPS-capable operation |
| Key administration | **currently implemented**: bounded key identity/version evidence | **operator-required**: key creation, rotation approval, retirement, and separation of duties |
| Key availability | **currently implemented**: startup health probe and fail-closed dispatch | **operator-required**: regional redundancy, service limits, recovery objectives, and availability budget |
| Regulated mode | **currently implemented**: fail-closed regulated configuration behavior | **operator-required**: enable and govern the deployment mode |
| Workload identity | **currently implemented**: provider/client identity seams and internal service authentication | **operator-required**: issue, rotate, and monitor workload identities |
| Redaction | **currently implemented**: secret-envelope, log, route, and diagnostics redaction | **operator-required**: protect operator tooling and prevent out-of-band logging of secrets |
| Non-PII audit | **currently implemented**: canonical HMAC attribution and append-only audit intake | **operator-required**: retention, access control, reconciliation, and privacy review |
| Scope ceilings | **currently implemented**: exact scope and origin validations | **operator-required**: approve minimum scopes and review drift |
| Offboarding | **currently implemented**: scoped live-row lifecycle and pending revocation | **operator-required**: initiate, authorize, and verify every grant and ticket |
| Vendor revocation | **currently implemented**: upstream revocation and retry state | **operator-required**: validate provider semantics and unresolved grants; software cannot attest upstream deletion |
| BAAs/DPAs | **planned** only as external governance integration, not an application control | **operator-required** and dependent on the deployed hosting/KMS/governance environment |
| Retention | **currently implemented**: retention inputs, evidence, and bounded safe-delete timestamps | **operator-required**: set, enforce, and document database/audit/KMS retention |
| WORM/SIEM | **currently implemented**: append-only audit intake and WORM acknowledgment interfaces | **operator-required** and **dependent on the deployed hosting/KMS/governance environment**: provision the destination and verify immutability |
| PITR | **currently implemented**: key-reference evidence and recovery-sensitive rotation calculations | **operator-required**: provision, test, retain, restore, and delete backups/PITR copies |
| Regional deployment | **currently implemented**: exact region/issuer/origin routing ceilings | **operator-required** and **dependent on the deployed hosting/KMS/governance environment**: infrastructure placement, residency, and contractual guarantees |

Routing controls cannot attest to or substitute for infrastructure placement, residency, data processing agreements, business associate agreements, FIPS-capable HSM/KMS operation, upstream deletion, or retention guarantees.

## Operational evidence

Retain the following without secret material:

- migration and role preflight output;
- forced-RLS and role-attribute snapshots;
- startup KMS probe evidence;
- provider/configuration and exact-origin diagnostics;
- rewrap convergence and `safeToDeleteAfterUtc`;
- revoke/offboard and upstream-pending evidence;
- PITR restore drill results;
- audit-HMAC version and non-PII reconciliation evidence;
- container image digest, numeric user, dropped capabilities, dumpability, and no-shell checks.

## Documentation authority

KEK/rewrap/DR and audit-HMAC rotation are operator procedures in the P11 guides. ADR-022 and ADR-026 retain the package and migration ownership decisions. This document adds operations and shared responsibility without changing settled wire semantics.
