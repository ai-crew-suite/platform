CREATE TABLE IF NOT EXISTS public.connections (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  connection_id TEXT NOT NULL CHECK (btrim(connection_id) <> ''),
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user', 'service')),
  principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
  provider_instance_id TEXT NOT NULL CHECK (btrim(provider_instance_id) <> ''),
  provider_account_id TEXT NOT NULL CHECK (btrim(provider_account_id) <> ''),
  status TEXT NOT NULL CHECK (status IN (
    'connected', 'insufficient_permission', 'expired', 'revoked', 'reconnect_required'
  )),
  granted_permissions JSONB NOT NULL,
  generation BIGINT NOT NULL CHECK (generation >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connection_id),
  UNIQUE (tenant_id, principal_kind, principal_id, provider_instance_id, provider_account_id)
);

CREATE TABLE IF NOT EXISTS public.credential_payloads (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  connection_id TEXT NOT NULL CHECK (btrim(connection_id) <> ''),
  envelope_version SMALLINT NOT NULL DEFAULT 1
    CHECK (envelope_version = 1),
  kek_provider TEXT NOT NULL CHECK (
    btrim(kek_provider) <> '' AND octet_length(kek_provider) <= 128
  ),
  kek_wrap_algorithm TEXT NOT NULL CHECK (kek_wrap_algorithm IN (
    'AES-256-GCM', 'RSA-OAEP-256', 'HMAC-SHA256-KDF', 'KMS-MANAGED'
  )),
  payload_algorithm TEXT NOT NULL CHECK (payload_algorithm = 'AES-256-GCM'),
  ciphertext BYTEA NOT NULL CHECK (
    octet_length(ciphertext) > 0 AND octet_length(ciphertext) <= 32768
  ),
  nonce BYTEA NOT NULL CHECK (octet_length(nonce) = 12),
  auth_tag BYTEA NOT NULL CHECK (octet_length(auth_tag) = 16),
  wrapped_dek BYTEA NOT NULL CHECK (
    octet_length(wrapped_dek) > 0 AND octet_length(wrapped_dek) <= 4096
  ),
  kek_id TEXT NOT NULL CHECK (
    btrim(kek_id) <> '' AND octet_length(kek_id) <= 512
  ),
  kek_version TEXT NOT NULL CHECK (
    btrim(kek_version) <> '' AND octet_length(kek_version) <= 128
  ),
  generation BIGINT NOT NULL CHECK (generation >= 0),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connection_id),
  FOREIGN KEY (tenant_id, connection_id)
    REFERENCES public.connections (tenant_id, connection_id)
);

ALTER TABLE public.credential_payloads
  ADD COLUMN IF NOT EXISTS envelope_version SMALLINT,
  ADD COLUMN IF NOT EXISTS kek_provider TEXT,
  ADD COLUMN IF NOT EXISTS kek_wrap_algorithm TEXT,
  ADD COLUMN IF NOT EXISTS payload_algorithm TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.credential_payloads
    WHERE envelope_version IS NULL
       OR kek_provider IS NULL
       OR kek_wrap_algorithm IS NULL
       OR payload_algorithm IS NULL
  ) THEN
    RAISE EXCEPTION
      'credential_payloads requires operator-verified P4 envelope metadata';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'token_broker_kek_probe'
  ) THEN
    CREATE ROLE token_broker_kek_probe NOLOGIN BYPASSRLS;
  END IF;
END
$$;

GRANT SELECT (kek_id, kek_version)
  ON public.credential_payloads TO token_broker_kek_probe;

CREATE OR REPLACE FUNCTION public.probe_token_broker_kek_references(
  p_limit INTEGER
)
RETURNS TABLE (kek_id TEXT, kek_version TEXT)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT DISTINCT credential_payloads.kek_id, credential_payloads.kek_version
  FROM public.credential_payloads
  ORDER BY credential_payloads.kek_id, credential_payloads.kek_version
  LIMIT GREATEST(1, LEAST(p_limit, 129))
$$;

ALTER FUNCTION public.probe_token_broker_kek_references(INTEGER)
  OWNER TO token_broker_kek_probe;
REVOKE ALL ON FUNCTION public.probe_token_broker_kek_references(INTEGER)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.probe_token_broker_kek_references(INTEGER)
  TO token_broker;

ALTER TABLE public.credential_payloads
  ALTER COLUMN envelope_version SET DEFAULT 1,
  ALTER COLUMN envelope_version SET NOT NULL,
  ALTER COLUMN kek_provider SET NOT NULL,
  ALTER COLUMN kek_wrap_algorithm SET NOT NULL,
  ALTER COLUMN payload_algorithm SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credential_payloads_envelope_version_check'
      AND conrelid = 'public.credential_payloads'::regclass
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_envelope_version_check
      CHECK (envelope_version = 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credential_payloads_kek_algorithm_check'
      AND conrelid = 'public.credential_payloads'::regclass
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_kek_algorithm_check
      CHECK (kek_wrap_algorithm IN (
        'AES-256-GCM', 'RSA-OAEP-256', 'HMAC-SHA256-KDF', 'KMS-MANAGED'
      ));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credential_payloads_payload_algorithm_check'
      AND conrelid = 'public.credential_payloads'::regclass
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_payload_algorithm_check
      CHECK (payload_algorithm = 'AES-256-GCM');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credential_payloads_binary_lengths_check'
      AND conrelid = 'public.credential_payloads'::regclass
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_binary_lengths_check
      CHECK (
        octet_length(ciphertext) BETWEEN 1 AND 32768
        AND octet_length(nonce) = 12
        AND octet_length(auth_tag) = 16
        AND octet_length(wrapped_dek) BETWEEN 1 AND 4096
      );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.connector_generation_fences (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  connector_id TEXT NOT NULL CHECK (btrim(connector_id) <> ''),
  fence_generation BIGINT NOT NULL CHECK (fence_generation >= 0),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connector_id)
);

CREATE INDEX IF NOT EXISTS connections_tenant_principal_status_idx
  ON public.connections (tenant_id, principal_id, status);
CREATE INDEX IF NOT EXISTS credential_payloads_tenant_connection_generation_idx
  ON public.credential_payloads (tenant_id, connection_id, generation);

SELECT public.enable_tenant_rls('public.connections'::regclass);
SELECT public.enable_tenant_rls('public.credential_payloads'::regclass);
SELECT public.enable_tenant_rls('public.connector_generation_fences'::regclass);

REVOKE ALL ON public.runs, public.run_admission_idempotency,
  public.run_milestones, public.run_events, public.sessions,
  public.session_compactions, public.artifacts, public.revision_catalog,
  public.finops_ledger, public.audit_log, public.connections,
  public.credential_payloads, public.connector_generation_fences
  FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_runtime, token_broker;
GRANT SELECT, INSERT, UPDATE ON public.runs TO app_runtime;
GRANT SELECT, INSERT ON public.run_admission_idempotency,
  public.run_milestones, public.run_events, public.session_compactions,
  public.artifacts, public.revision_catalog, public.finops_ledger,
  public.audit_log TO app_runtime;
GRANT UPDATE (worm_protected_at, worm_receipt_id)
  ON public.audit_log TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.sessions TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.connections TO token_broker;
GRANT DELETE ON public.connections TO token_broker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.credential_payloads,
  public.connector_generation_fences TO token_broker;
REVOKE ALL ON public.credential_payloads FROM app_runtime;
