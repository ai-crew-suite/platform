ALTER TABLE public.connections
  ADD COLUMN IF NOT EXISTS last_used_at_utc TIMESTAMPTZ;

UPDATE public.connections
SET last_used_at_utc = updated_at_utc
WHERE last_used_at_utc IS NULL;

ALTER TABLE public.connections
  ALTER COLUMN last_used_at_utc SET DEFAULT clock_timestamp(),
  ALTER COLUMN last_used_at_utc SET NOT NULL;

ALTER TABLE public.credential_payloads
  ADD COLUMN IF NOT EXISTS last_rewrapped_at_utc TIMESTAMPTZ;

ALTER TABLE public.pending_connection_revocations
  ADD COLUMN IF NOT EXISTS retry_envelope JSONB,
  ADD COLUMN IF NOT EXISTS retry_generation BIGINT,
  ADD COLUMN IF NOT EXISTS worker_lease_id TEXT,
  ADD COLUMN IF NOT EXISTS worker_lease_expires_at_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terminal_failure_code TEXT;

UPDATE public.pending_connection_revocations
SET retry_envelope = '{}'::jsonb,
    retry_generation = GREATEST(1, attempt_count + 1),
    status = 'failed',
    terminal_failure_code = 'pre_p8_retry_material_unavailable'
WHERE retry_envelope IS NULL OR retry_generation IS NULL;

ALTER TABLE public.pending_connection_revocations
  ALTER COLUMN retry_envelope SET NOT NULL,
  ALTER COLUMN retry_generation SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pending_connection_revocations'::regclass
      AND conname = 'pending_connection_revocations_retry_generation_check'
  ) THEN
    ALTER TABLE public.pending_connection_revocations
      ADD CONSTRAINT pending_connection_revocations_retry_generation_check
      CHECK (retry_generation >= 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pending_connection_revocations'::regclass
      AND conname = 'pending_connection_revocations_worker_lease_check'
  ) THEN
    ALTER TABLE public.pending_connection_revocations
      ADD CONSTRAINT pending_connection_revocations_worker_lease_check
      CHECK (
        worker_lease_id IS NULL OR (
          worker_lease_id = btrim(worker_lease_id)
          AND octet_length(worker_lease_id) BETWEEN 1 AND 256
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pending_connection_revocations'::regclass
      AND conname = 'pending_connection_revocations_terminal_failure_check'
  ) THEN
    ALTER TABLE public.pending_connection_revocations
      ADD CONSTRAINT pending_connection_revocations_terminal_failure_check
      CHECK (
        terminal_failure_code IS NULL OR (
          terminal_failure_code = btrim(terminal_failure_code)
          AND octet_length(terminal_failure_code) BETWEEN 1 AND 128
        )
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS connections_idle_selection_idx
  ON public.connections (
    tenant_id, status, last_used_at_utc, connection_id
  );

CREATE INDEX IF NOT EXISTS connections_principal_offboard_idx
  ON public.connections (
    tenant_id, principal_kind, principal_id, connection_id
  );

CREATE INDEX IF NOT EXISTS credential_payloads_deprecated_kek_idx
  ON public.credential_payloads (
    tenant_id, kek_id, kek_version, connection_id
  );

CREATE INDEX IF NOT EXISTS pending_connection_revocations_due_idx
  ON public.pending_connection_revocations (
    next_attempt_at_utc, created_at_utc, connection_id
  )
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.broker_admin_approval_artifacts (
  tenant_id TEXT NOT NULL CHECK (
    tenant_id = btrim(tenant_id)
    AND octet_length(tenant_id) BETWEEN 1 AND 256
  ),
  approval_id TEXT NOT NULL CHECK (
    approval_id = btrim(approval_id)
    AND octet_length(approval_id) BETWEEN 1 AND 256
  ),
  signed_artifact_digest CHAR(64) NOT NULL
    CHECK (signed_artifact_digest ~ '^[0-9a-f]{64}$'),
  issuer_key_version TEXT NOT NULL CHECK (
    issuer_key_version = btrim(issuer_key_version)
    AND octet_length(issuer_key_version) BETWEEN 1 AND 128
  ),
  operator_hash CHAR(64) NOT NULL
    CHECK (operator_hash ~ '^[0-9a-f]{64}$'),
  approver_operator_hash CHAR(64) NOT NULL
    CHECK (approver_operator_hash ~ '^[0-9a-f]{64}$'),
  action_digest CHAR(64) NOT NULL
    CHECK (action_digest ~ '^[0-9a-f]{64}$'),
  auth_method TEXT NOT NULL CHECK (auth_method IN ('mtls', 'signed-jwt')),
  nonce TEXT NOT NULL CHECK (
    nonce = btrim(nonce)
    AND octet_length(nonce) BETWEEN 1 AND 256
  ),
  issued_at_utc TIMESTAMPTZ NOT NULL,
  expires_at_utc TIMESTAMPTZ NOT NULL,
  revoked_at_utc TIMESTAMPTZ,
  consumed_at_utc TIMESTAMPTZ,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, approval_id),
  CHECK (expires_at_utc > issued_at_utc),
  CHECK (operator_hash <> approver_operator_hash)
);

CREATE UNIQUE INDEX IF NOT EXISTS
  broker_admin_approval_artifacts_nonce_idx
  ON public.broker_admin_approval_artifacts (tenant_id, nonce);

CREATE INDEX IF NOT EXISTS broker_admin_approval_artifacts_lookup_idx
  ON public.broker_admin_approval_artifacts (
    tenant_id, approval_id, action_digest, expires_at_utc
  );

CREATE OR REPLACE FUNCTION public.list_broker_pending_revocations(
  p_now TIMESTAMPTZ,
  p_limit INTEGER
)
RETURNS TABLE (
  tenant_id TEXT,
  connection_id TEXT,
  provider_instance_id TEXT,
  principal_hash TEXT,
  audit_hmac_key_version TEXT,
  pending_reason TEXT,
  retry_envelope JSONB,
  retry_generation BIGINT,
  attempt_count INTEGER,
  created_at_utc TIMESTAMPTZ,
  next_attempt_at_utc TIMESTAMPTZ
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT tenant_id, connection_id, provider_instance_id,
         principal_hash::text, audit_hmac_key_version,
         pending_reason, retry_envelope, retry_generation,
         attempt_count, created_at_utc, next_attempt_at_utc
  FROM public.pending_connection_revocations
  WHERE next_attempt_at_utc <= p_now
    AND (
      worker_lease_expires_at_utc IS NULL
      OR worker_lease_expires_at_utc <= p_now
    )
    AND status = 'pending'
  ORDER BY next_attempt_at_utc, created_at_utc, connection_id
  LIMIT GREATEST(1, LEAST(p_limit, 100))
$$;

CREATE OR REPLACE FUNCTION public.list_broker_idle_connections(
  p_tenant_id TEXT,
  p_cutoff TIMESTAMPTZ,
  p_limit INTEGER
)
RETURNS TABLE (
  connection_id TEXT,
  tenant_id TEXT,
  principal_kind TEXT,
  principal_id TEXT,
  provider_instance_id TEXT,
  generation BIGINT,
  last_used_at_utc TIMESTAMPTZ
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT connection_id, tenant_id, principal_kind, principal_id,
         provider_instance_id, generation, last_used_at_utc
  FROM public.connections
  WHERE (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
    AND last_used_at_utc <= p_cutoff
  ORDER BY last_used_at_utc, connection_id
  LIMIT GREATEST(1, LEAST(p_limit, 1000))
$$;

CREATE OR REPLACE FUNCTION public.prune_broker_expired_consents(
  p_now TIMESTAMPTZ,
  p_limit INTEGER
)
RETURNS TABLE (tenant_id TEXT, consent_id TEXT)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  WITH expired AS (
    SELECT tenant_id, consent_id, state_hash
    FROM public.oauth_consents
    WHERE (
      (status = 'pending' AND expires_at_utc <= p_now)
      OR (
        status = 'exchanging'
        AND claim_lease_expires_at_utc <= p_now
      )
    )
    ORDER BY expires_at_utc, consent_id
    LIMIT GREATEST(1, LEAST(p_limit, 1000))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.oauth_consents AS consent
  SET status = 'failed',
      failure_code = CASE
        WHEN consent.status = 'pending' THEN 'expired'
        ELSE 'exchange_lease_expired'
      END,
      claim_lease_expires_at_utc = NULL,
      code_verifier_ciphertext = NULL
  FROM expired
  WHERE consent.tenant_id = expired.tenant_id
    AND consent.consent_id = expired.consent_id
    AND consent.state_hash = expired.state_hash
  RETURNING consent.tenant_id, consent.consent_id
$$;

CREATE OR REPLACE FUNCTION public.has_broker_expired_consents(
  p_now TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.oauth_consents
    WHERE (
      (status = 'pending' AND expires_at_utc <= p_now)
      OR (
        status = 'exchanging'
        AND claim_lease_expires_at_utc <= p_now
      )
    )
  )
$$;

REVOKE ALL ON FUNCTION public.list_broker_pending_revocations(
  TIMESTAMPTZ, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_broker_idle_connections(
  TEXT, TIMESTAMPTZ, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prune_broker_expired_consents(
  TIMESTAMPTZ, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_broker_expired_consents(
  TIMESTAMPTZ
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_broker_pending_revocations(
  TIMESTAMPTZ, INTEGER
) TO token_broker;
GRANT EXECUTE ON FUNCTION public.list_broker_idle_connections(
  TEXT, TIMESTAMPTZ, INTEGER
) TO token_broker;
GRANT EXECUTE ON FUNCTION public.prune_broker_expired_consents(
  TIMESTAMPTZ, INTEGER
) TO token_broker;
GRANT EXECUTE ON FUNCTION public.has_broker_expired_consents(
  TIMESTAMPTZ
) TO token_broker;

SELECT public.enable_tenant_rls(
  'public.broker_admin_approval_artifacts'::regclass
);
SELECT public.enable_tenant_rls(
  'public.pending_connection_revocations'::regclass
);

REVOKE ALL ON public.pending_connection_revocations,
  public.broker_admin_approval_artifacts FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    REVOKE ALL ON public.pending_connection_revocations,
      public.broker_admin_approval_artifacts FROM app_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_backend') THEN
    REVOKE ALL ON public.pending_connection_revocations,
      public.broker_admin_approval_artifacts FROM platform_backend;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'execution_worker') THEN
    REVOKE ALL ON public.pending_connection_revocations,
      public.broker_admin_approval_artifacts FROM execution_worker;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.pending_connection_revocations TO token_broker;
GRANT SELECT, INSERT, UPDATE
  ON public.broker_admin_approval_artifacts TO token_broker;
REVOKE DELETE ON public.broker_admin_approval_artifacts FROM token_broker;
