# Token Broker Audit HMAC Key Rotation

## Operator-owned key

`tenantAuditHmacKey` is operator-owned material. The only broker injection boundary is:

- `TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION`
- `TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64`

Never place the raw key or `tenantAuditHmacKey` in `app-config.yaml`, source, fixtures, logs, or deployment documentation.

The configured key must be 32 bytes. Principal attribution uses:

```text
HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)
```

The canonical principal is non-PII. Before audit intake, remove raw `providerAccountId`, email, raw entity reference, sensitive ticket description, operator name, and other PII.

## Rotation procedure

1. Create and activate the next version in the operator secret store or HSM/KMS.
2. Inject the new version and 32-byte key through the two environment variables.
3. Atomically restart/roll the broker so all new audit events freeze the matching explicit `auditHmacKeyVersion`.
4. Verify new principal attribution and audit rows carry the active version.
5. Verify append-only intake and the WORM acknowledgment path remain available. Audit failure must fail closed for mutation boundaries.
6. Retain old key material only for historical verification and reconciliation.
7. Retire old material after the operator retention and drill window, with a recorded verification checkpoint.

Do not expose or downgrade old-key verification to application traffic. Rotation does not re-key historical HMAC values; old material is used only for bounded historical verification.

The authoritative design records for rotation, fail-closed audit, append-only intake, and WORM acknowledgment are ADR-008, RFC-004, REQ-012, and REQ-013. RFC-007 is not an audit authority.

**Designed-For Regulated Deployments.** WORM/SIEM acknowledgments, key administration, storage retention, and operator identity governance are deployment responsibilities, with no SOC 2, HIPAA, or FINRA certification claim.
