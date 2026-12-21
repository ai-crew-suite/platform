CREATE TABLE IF NOT EXISTS public.pending_connection_revocations (
  tenant_id TEXT NOT NULL CHECK (
    btrim(tenant_id) <> '' AND tenant_id = btrim(tenant_id)
    AND octet_length(tenant_id) <= 256
  ),
  connection_id TEXT NOT NULL CHECK (
    btrim(connection_id) <> '' AND connection_id = btrim(connection_id)
    AND octet_length(connection_id) <= 256
  ),
  provider_instance_id TEXT NOT NULL CHECK (
    btrim(provider_instance_id) <> '' AND provider_instance_id = btrim(provider_instance_id)
    AND octet_length(provider_instance_id) <= 256
  ),
  pending_reason TEXT NOT NULL CHECK (pending_reason IN (
    'upstream_failed', 'upstream_timeout', 'unsupported'
  )),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0
    CHECK (attempt_count BETWEEN 0 AND 1000000),
  principal_hash CHAR(64) NOT NULL
    CHECK (principal_hash ~ '^[0-9a-f]{64}$'),
  audit_hmac_key_version TEXT NOT NULL CHECK (
    btrim(audit_hmac_key_version) <> '' AND
    audit_hmac_key_version = btrim(audit_hmac_key_version) AND
    octet_length(audit_hmac_key_version) <= 128
  ),
  last_attempt_at_utc TIMESTAMPTZ,
  next_attempt_at_utc TIMESTAMPTZ,
  completed_at_utc TIMESTAMPTZ,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connection_id)
);

SELECT public.enable_tenant_rls(
  'public.pending_connection_revocations'::regclass
);

REVOKE ALL ON public.pending_connection_revocations FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    REVOKE ALL ON public.pending_connection_revocations FROM app_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_backend') THEN
    REVOKE ALL ON public.pending_connection_revocations FROM platform_backend;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'execution_worker') THEN
    REVOKE ALL ON public.pending_connection_revocations FROM execution_worker;
  END IF;
END
$$;

GRANT INSERT ON public.pending_connection_revocations TO token_broker;
GRANT DELETE ON public.connections TO token_broker;

REVOKE INSERT, UPDATE, DELETE ON public.oauth_consents FROM token_broker;
GRANT UPDATE (
  status,
  claim_lease_expires_at_utc,
  completed_at_utc,
  resulting_connection_id,
  failure_code,
  code_verifier_ciphertext
) ON public.oauth_consents TO token_broker;
