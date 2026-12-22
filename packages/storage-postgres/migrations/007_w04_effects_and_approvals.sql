CREATE TABLE IF NOT EXISTS public.capability_effect_ledger (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  logical_run_id TEXT NOT NULL CHECK (btrim(logical_run_id) <> ''),
  operation_key TEXT NOT NULL CHECK (btrim(operation_key) <> ''),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'committed', 'effect_outcome_unknown', 'failed'
  )),
  payload_digest TEXT NOT NULL,
  receipt_id TEXT,
  outcome_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, logical_run_id, operation_key),
  FOREIGN KEY (tenant_id, logical_run_id)
    REFERENCES public.runs (tenant_id, logical_run_id)
);

CREATE TABLE IF NOT EXISTS public.approval_requests (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  approval_id TEXT NOT NULL CHECK (btrim(approval_id) <> ''),
  run_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  requester_principal_id TEXT NOT NULL,
  approver_principal_id TEXT,
  payload_digest TEXT NOT NULL,
  connector_revision_digest TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  capability_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'approved', 'rejected', 'expired', 'superseded'
  )),
  version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  approval_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, approval_id),
  UNIQUE (tenant_id, run_id, checkpoint_id, attempt, payload_digest),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.approval_decisions (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  approval_id TEXT NOT NULL,
  approver_principal_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  payload_digest TEXT NOT NULL,
  connector_revision_digest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('approve', 'reject', 'modify')),
  expected_version BIGINT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, approval_id, approver_principal_id),
  FOREIGN KEY (tenant_id, approval_id)
    REFERENCES public.approval_requests (tenant_id, approval_id)
);

CREATE TABLE IF NOT EXISTS public.oauth_consents (
  tenant_id TEXT NOT NULL CHECK (
    btrim(tenant_id) <> '' AND tenant_id = btrim(tenant_id)
  ),
  principal_id TEXT NOT NULL,
  consent_id TEXT NOT NULL CHECK (
    btrim(consent_id) <> '' AND consent_id = btrim(consent_id)
    AND octet_length(consent_id) <= 256
  ),
  connector_id TEXT NOT NULL,
  connector_revision_digest TEXT NOT NULL,
  requested_scopes JSONB NOT NULL,
  state_hash CHAR(64) NOT NULL CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  redirect_uri TEXT NOT NULL CHECK (
    btrim(redirect_uri) <> '' AND redirect_uri = btrim(redirect_uri)
    AND octet_length(redirect_uri) <= 2048
  ),
  code_verifier_ciphertext BYTEA CHECK (
    code_verifier_ciphertext IS NULL OR
    octet_length(code_verifier_ciphertext) BETWEEN 1 AND 8192
  ),
  expires_at_utc TIMESTAMPTZ NOT NULL,
  claim_lease_expires_at_utc TIMESTAMPTZ,
  completed_at_utc TIMESTAMPTZ,
  provider_account_id TEXT,
  resulting_connection_id TEXT,
  failure_code TEXT CHECK (
    failure_code IS NULL OR
    (btrim(failure_code) <> '' AND octet_length(failure_code) <= 128)
  ),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'exchanging', 'completed', 'failed'
  )),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, state_hash)
);

ALTER TABLE public.oauth_consents
  ADD COLUMN IF NOT EXISTS state_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS consent_id TEXT,
  ADD COLUMN IF NOT EXISTS redirect_uri TEXT,
  ADD COLUMN IF NOT EXISTS code_verifier_ciphertext BYTEA,
  ADD COLUMN IF NOT EXISTS claim_lease_expires_at_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resulting_connection_id TEXT,
  ADD COLUMN IF NOT EXISTS failure_code TEXT,
  ADD COLUMN IF NOT EXISTS expires_at_utc TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'oauth_consents'
      AND column_name = 'callback_nonce'
  ) THEN
    UPDATE public.oauth_consents
    SET state_hash = lower(encode(digest(callback_nonce, 'sha256'), 'hex'))
    WHERE state_hash IS NULL;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'oauth_consents'
      AND column_name = 'expires_at'
  ) THEN
    UPDATE public.oauth_consents
    SET expires_at_utc = expires_at
    WHERE expires_at_utc IS NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.oauth_consents
    WHERE state_hash IS NULL
       OR state_hash !~ '^[0-9a-f]{64}$'
       OR expires_at_utc IS NULL
  ) THEN
    RAISE EXCEPTION 'oauth_consents contains invalid legacy state metadata';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.oauth_consents
    WHERE consent_id IS NULL
       OR consent_id = ''
       OR consent_id <> btrim(consent_id)
       OR octet_length(consent_id) > 256
       OR redirect_uri IS NULL
       OR redirect_uri = ''
       OR redirect_uri <> btrim(redirect_uri)
       OR octet_length(redirect_uri) > 2048
  ) THEN
    RAISE EXCEPTION
      'oauth_consents requires operator-verified P7 consent identity and redirect metadata';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.oauth_consents
    GROUP BY tenant_id, state_hash
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'oauth_consents contains duplicate state hashes';
  END IF;
END
$$;

DO $$
DECLARE
  constraint_record RECORD;
BEGIN
  FOR constraint_record IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND contype = 'p'
      AND pg_get_constraintdef(oid) ~ '(callback_nonce|expires_at)'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.oauth_consents DROP CONSTRAINT %I',
      constraint_record.conname
    );
  END LOOP;
  FOR constraint_record IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND contype <> 'n'
      AND contype <> 'p'
      AND pg_get_constraintdef(oid) ~
        '(callback_nonce|expires_at|status.*pending)'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.oauth_consents DROP CONSTRAINT %I',
      constraint_record.conname
    );
  END LOOP;
END
$$;

UPDATE public.oauth_consents
SET failure_code = CASE
      WHEN status = 'expired' THEN 'expired'
      WHEN status = 'mismatch' THEN 'mismatch'
      WHEN status = 'cancelled' THEN 'cancelled'
      ELSE failure_code
    END,
    status = CASE
      WHEN status IN ('expired', 'mismatch', 'cancelled') THEN 'failed'
      ELSE status
    END;

ALTER TABLE public.oauth_consents
  DROP COLUMN IF EXISTS callback_nonce,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS flow_json,
  ALTER COLUMN state_hash SET NOT NULL,
  ALTER COLUMN consent_id SET NOT NULL,
  ALTER COLUMN redirect_uri SET NOT NULL,
  ALTER COLUMN expires_at_utc SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_pkey'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_pkey
      PRIMARY KEY (tenant_id, state_hash);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_state_hash_check'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_state_hash_check
      CHECK (state_hash ~ '^[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_status_check'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_status_check
      CHECK (status IN ('pending', 'exchanging', 'completed', 'failed'));
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_failure_code_check'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_failure_code_check
      CHECK (
        failure_code IS NULL OR
        (btrim(failure_code) <> '' AND octet_length(failure_code) <= 128)
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_p7_identity_check'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_p7_identity_check
      CHECK (
        consent_id = btrim(consent_id)
        AND consent_id <> ''
        AND octet_length(consent_id) <= 256
        AND redirect_uri = btrim(redirect_uri)
        AND redirect_uri <> ''
        AND octet_length(redirect_uri) <= 2048
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.oauth_consents'::regclass
      AND conname = 'oauth_consents_verifier_ciphertext_check'
  ) THEN
    ALTER TABLE public.oauth_consents
      ADD CONSTRAINT oauth_consents_verifier_ciphertext_check
      CHECK (
        code_verifier_ciphertext IS NULL OR
        octet_length(code_verifier_ciphertext) BETWEEN 1 AND 8192
      );
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS oauth_consents_tenant_state_hash_uidx
  ON public.oauth_consents (tenant_id, state_hash);
CREATE INDEX IF NOT EXISTS oauth_consents_tenant_principal_state_idx
  ON public.oauth_consents (tenant_id, principal_id, state_hash);
CREATE UNIQUE INDEX IF NOT EXISTS oauth_consents_tenant_principal_consent_uidx
  ON public.oauth_consents (tenant_id, principal_id, consent_id);
CREATE INDEX IF NOT EXISTS capability_effect_ledger_tenant_run_idx
  ON public.capability_effect_ledger (tenant_id, logical_run_id, operation_key);
CREATE INDEX IF NOT EXISTS approval_requests_tenant_run_idx
  ON public.approval_requests (tenant_id, run_id, checkpoint_id, attempt);

SELECT public.enable_tenant_rls('public.capability_effect_ledger'::regclass);
SELECT public.enable_tenant_rls('public.approval_requests'::regclass);
SELECT public.enable_tenant_rls('public.approval_decisions'::regclass);
SELECT public.enable_tenant_rls('public.oauth_consents'::regclass);

REVOKE ALL ON public.capability_effect_ledger,
  public.approval_requests, public.approval_decisions,
  public.oauth_consents FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.capability_effect_ledger,
  public.approval_requests, public.approval_decisions,
  public.oauth_consents TO app_runtime;
