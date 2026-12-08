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
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  principal_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  connector_revision_digest TEXT NOT NULL,
  requested_scopes JSONB NOT NULL,
  callback_nonce TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  provider_account_id TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'completed', 'expired', 'mismatch', 'cancelled'
  )),
  flow_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, callback_nonce),
  UNIQUE (tenant_id, principal_id, connector_id, callback_nonce)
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

CREATE INDEX IF NOT EXISTS capability_effect_ledger_tenant_run_idx
  ON public.capability_effect_ledger (tenant_id, logical_run_id, operation_key);
CREATE INDEX IF NOT EXISTS approval_requests_tenant_run_idx
  ON public.approval_requests (tenant_id, run_id, checkpoint_id, attempt);
CREATE INDEX IF NOT EXISTS oauth_consents_tenant_principal_idx
  ON public.oauth_consents (tenant_id, principal_id, connector_id);

SELECT public.enable_tenant_rls('public.capability_effect_ledger'::regclass);
SELECT public.enable_tenant_rls('public.approval_requests'::regclass);
SELECT public.enable_tenant_rls('public.approval_decisions'::regclass);
SELECT public.enable_tenant_rls('public.oauth_consents'::regclass);
SELECT public.enable_tenant_rls('public.credential_refresh_lease'::regclass);

REVOKE ALL ON public.capability_effect_ledger,
  public.approval_requests, public.approval_decisions,
  public.oauth_consents, public.credential_refresh_lease FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.capability_effect_ledger,
  public.approval_requests, public.approval_decisions,
  public.oauth_consents TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.credential_refresh_lease
  TO token_broker;
