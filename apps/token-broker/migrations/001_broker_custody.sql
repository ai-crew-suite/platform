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

CREATE TABLE IF NOT EXISTS public.connector_generation_fences (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  connector_id TEXT NOT NULL CHECK (btrim(connector_id) <> ''),
  fence_generation BIGINT NOT NULL CHECK (fence_generation >= 0),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connector_id)
);

CREATE TABLE IF NOT EXISTS public.credential_refresh_lease (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  connection_id TEXT NOT NULL,
  holder_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  generation BIGINT NOT NULL CHECK (generation >= 0),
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
    WHERE envelope_version IS DISTINCT FROM 1
       OR kek_provider IS NULL
       OR btrim(kek_provider) = ''
       OR octet_length(kek_provider) > 128
       OR kek_id IS NULL
       OR btrim(kek_id) = ''
       OR octet_length(kek_id) > 512
       OR kek_version IS NULL
       OR btrim(kek_version) = ''
       OR octet_length(kek_version) > 128
       OR kek_wrap_algorithm IS NULL
       OR kek_wrap_algorithm NOT IN (
         'AES-256-GCM',
         'RSA-OAEP-256',
         'HMAC-SHA256-KDF',
         'KMS-MANAGED'
       )
       OR payload_algorithm IS DISTINCT FROM 'AES-256-GCM'
       OR octet_length(ciphertext) NOT BETWEEN 1 AND 32768
       OR octet_length(nonce) <> 12
       OR octet_length(auth_tag) <> 16
       OR octet_length(wrapped_dek) NOT BETWEEN 1 AND 4096
  ) THEN
    RAISE EXCEPTION
      'credential_payloads requires operator-verified P4 envelope metadata';
  END IF;
END
$$;

ALTER TABLE public.credential_payloads
  ALTER COLUMN envelope_version SET DEFAULT 1,
  ALTER COLUMN envelope_version SET NOT NULL,
  ALTER COLUMN kek_provider SET NOT NULL,
  ALTER COLUMN kek_wrap_algorithm SET NOT NULL,
  ALTER COLUMN payload_algorithm SET NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.credential_payloads'::regclass
      AND conname = 'credential_payloads_kek_algorithm_check'
  ) THEN
    ALTER TABLE public.credential_payloads
      DROP CONSTRAINT credential_payloads_kek_algorithm_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.credential_payloads'::regclass
      AND conname = 'credential_payloads_kek_algorithm_check'
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_kek_algorithm_check
      CHECK (kek_wrap_algorithm IN (
        'AES-256-GCM', 'RSA-OAEP-256', 'HMAC-SHA256-KDF', 'KMS-MANAGED'
      ));
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.credential_payloads'::regclass
      AND conname = 'credential_payloads_envelope_version_check'
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_envelope_version_check
      CHECK (envelope_version = 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.credential_payloads'::regclass
      AND conname = 'credential_payloads_payload_algorithm_check'
  ) THEN
    ALTER TABLE public.credential_payloads
      ADD CONSTRAINT credential_payloads_payload_algorithm_check
      CHECK (payload_algorithm = 'AES-256-GCM');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.credential_payloads'::regclass
      AND conname = 'credential_payloads_binary_lengths_check'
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

CREATE INDEX IF NOT EXISTS credential_payloads_tenant_connection_generation_idx
  ON public.credential_payloads (tenant_id, connection_id, generation);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'token_broker_kek_probe'
  ) THEN
    CREATE ROLE token_broker_kek_probe NOLOGIN BYPASSRLS;
  ELSE
    ALTER ROLE token_broker_kek_probe NOLOGIN BYPASSRLS;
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

SELECT public.enable_tenant_rls('public.credential_payloads'::regclass);
SELECT public.enable_tenant_rls('public.connector_generation_fences'::regclass);
SELECT public.enable_tenant_rls('public.credential_refresh_lease'::regclass);

REVOKE ALL ON public.credential_payloads,
  public.connector_generation_fences,
  public.credential_refresh_lease FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    REVOKE ALL ON public.credential_payloads,
      public.connector_generation_fences,
      public.credential_refresh_lease FROM app_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_backend') THEN
    REVOKE ALL ON public.credential_payloads,
      public.connector_generation_fences,
      public.credential_refresh_lease FROM platform_backend;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'execution_worker') THEN
    REVOKE ALL ON public.credential_payloads,
      public.connector_generation_fences,
      public.credential_refresh_lease FROM execution_worker;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO token_broker;
GRANT SELECT, INSERT, UPDATE ON public.connections TO token_broker;
GRANT SELECT ON public.runs, public.oauth_consents TO token_broker;
GRANT SELECT, INSERT ON public.audit_log TO token_broker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.credential_payloads,
  public.connector_generation_fences,
  public.credential_refresh_lease TO token_broker;
