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
  ciphertext BYTEA NOT NULL CHECK (octet_length(ciphertext) > 0),
  nonce BYTEA NOT NULL CHECK (octet_length(nonce) > 0),
  auth_tag BYTEA NOT NULL CHECK (octet_length(auth_tag) > 0),
  wrapped_dek BYTEA NOT NULL CHECK (octet_length(wrapped_dek) > 0),
  kek_id TEXT NOT NULL CHECK (btrim(kek_id) <> ''),
  kek_version TEXT NOT NULL CHECK (btrim(kek_version) <> ''),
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
