CREATE TABLE IF NOT EXISTS public.control_plane_workflow_promotions (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  definition_id TEXT NOT NULL CHECK (btrim(definition_id) <> ''),
  active_revision TEXT NOT NULL CHECK (btrim(active_revision) <> ''),
  handlers_digest TEXT NOT NULL CHECK (btrim(handlers_digest) <> ''),
  manifest_digest TEXT NOT NULL CHECK (btrim(manifest_digest) <> ''),
  approval_ref TEXT NOT NULL CHECK (btrim(approval_ref) <> ''),
  approved_by TEXT NOT NULL CHECK (btrim(approved_by) <> ''),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  promoted_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, definition_id),
  FOREIGN KEY (tenant_id, definition_id, active_revision, handlers_digest)
    REFERENCES public.revision_catalog
      (tenant_id, definition_id, revision, handlers_digest)
);

CREATE TABLE IF NOT EXISTS public.control_plane_policy_state (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  kill_switch_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_recoveries (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  recovery_id TEXT NOT NULL CHECK (btrim(recovery_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  requested_by TEXT NOT NULL CHECK (btrim(requested_by) <> ''),
  action TEXT NOT NULL CHECK (action IN ('resume', 'retry', 'reconcile')),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'signalled', 'reconciled', 'failed')),
  audit_ref TEXT NOT NULL CHECK (btrim(audit_ref) <> ''),
  request_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, recovery_id),
  UNIQUE (tenant_id, run_id, recovery_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_stream_subscribers (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  subscriber_id TEXT NOT NULL CHECK (btrim(subscriber_id) <> ''),
  principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
  lease_until_utc TIMESTAMPTZ NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, run_id, subscriber_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE INDEX IF NOT EXISTS control_plane_stream_subscribers_lease_idx
  ON public.control_plane_stream_subscribers (tenant_id, run_id, lease_until_utc);
CREATE INDEX IF NOT EXISTS control_plane_recoveries_run_idx
  ON public.control_plane_recoveries (tenant_id, run_id, created_at_utc DESC);

SELECT public.enable_tenant_rls('public.control_plane_workflow_promotions'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_policy_state'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_recoveries'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_stream_subscribers'::regclass);

REVOKE ALL ON public.control_plane_workflow_promotions,
  public.control_plane_policy_state,
  public.control_plane_recoveries,
  public.control_plane_stream_subscribers FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.control_plane_workflow_promotions,
  public.control_plane_policy_state,
  public.control_plane_recoveries,
  public.control_plane_stream_subscribers TO app_runtime;
