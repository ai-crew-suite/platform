CREATE TABLE IF NOT EXISTS public.control_plane_schedules (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  schedule_id TEXT NOT NULL CHECK (btrim(schedule_id) <> ''),
  owner_principal_id TEXT NOT NULL CHECK (btrim(owner_principal_id) <> ''),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'paused', 'deleted')),
  record_json JSONB NOT NULL,
  version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, schedule_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_webhook_deliveries (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  adapter TEXT NOT NULL CHECK (btrim(adapter) <> ''),
  delivery_id TEXT NOT NULL CHECK (btrim(delivery_id) <> ''),
  service_principal_id TEXT NOT NULL CHECK (btrim(service_principal_id) <> ''),
  payload_digest TEXT NOT NULL,
  received_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, adapter, delivery_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_clarifications (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  clarification_id TEXT NOT NULL CHECK (btrim(clarification_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  checkpoint_id TEXT NOT NULL CHECK (btrim(checkpoint_id) <> ''),
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  payload_digest TEXT NOT NULL,
  responder_principal_id TEXT,
  response_json JSONB,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'resolved', 'expired', 'cancelled', 'superseded')),
  version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, clarification_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_followups (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  session_key TEXT NOT NULL CHECK (btrim(session_key) <> ''),
  followup_id TEXT NOT NULL CHECK (btrim(followup_id) <> ''),
  principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
  active_run_id TEXT NOT NULL CHECK (btrim(active_run_id) <> ''),
  payload_digest TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'admitted', 'withdrawn', 'superseded')),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, session_key, followup_id),
  FOREIGN KEY (tenant_id, session_key)
    REFERENCES public.sessions (tenant_id, session_key)
);

CREATE TABLE IF NOT EXISTS public.operator_feedback (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  score_id TEXT NOT NULL CHECK (btrim(score_id) <> ''),
  principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  turn_id TEXT NOT NULL CHECK (btrim(turn_id) <> ''),
  vote TEXT NOT NULL,
  vote_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, principal_id, run_id, turn_id),
  UNIQUE (tenant_id, score_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

SELECT public.enable_tenant_rls('public.control_plane_schedules'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_webhook_deliveries'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_clarifications'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_followups'::regclass);
SELECT public.enable_tenant_rls('public.operator_feedback'::regclass);

REVOKE ALL ON public.control_plane_schedules,
  public.control_plane_webhook_deliveries,
  public.control_plane_clarifications,
  public.control_plane_followups,
  public.operator_feedback FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.control_plane_schedules TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.control_plane_webhook_deliveries,
  public.control_plane_clarifications, public.control_plane_followups,
  public.operator_feedback TO app_runtime;
