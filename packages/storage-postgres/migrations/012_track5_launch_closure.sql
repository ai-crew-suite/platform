DO $$
BEGIN
  ALTER TABLE public.artifacts DROP CONSTRAINT IF EXISTS artifacts_lifecycle_state_check;
END
$$;
UPDATE public.artifacts SET lifecycle_state = 'captured'
WHERE lifecycle_state = 'staged';
ALTER TABLE public.artifacts
  ADD CONSTRAINT artifacts_lifecycle_state_check
  CHECK (lifecycle_state IN (
    'sandbox', 'captured', 'published', 'expired', 'unavailable'
  ));
ALTER TABLE public.artifacts ALTER COLUMN lifecycle_state SET DEFAULT 'captured';
ALTER TABLE public.vector_collections
  ADD COLUMN IF NOT EXISTS active_rebuild_id TEXT;

CREATE OR REPLACE FUNCTION public.guard_artifact_immutable_payload()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id
     OR NEW.run_id IS DISTINCT FROM OLD.run_id
     OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.byte_length IS DISTINCT FROM OLD.byte_length
     OR NEW.content_type IS DISTINCT FROM OLD.content_type
     OR NEW.inline_bytes IS DISTINCT FROM OLD.inline_bytes
     OR NEW.storage_uri IS DISTINCT FROM OLD.storage_uri
     OR NEW.key_version IS DISTINCT FROM OLD.key_version
     OR NEW.provenance IS DISTINCT FROM OLD.provenance
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'artifact_payload_immutable';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS artifacts_payload_immutable_guard ON public.artifacts;
CREATE TRIGGER artifacts_payload_immutable_guard
  BEFORE UPDATE ON public.artifacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_artifact_immutable_payload();

CREATE TABLE IF NOT EXISTS public.run_source_provenance (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  source_id TEXT NOT NULL CHECK (btrim(source_id) <> ''),
  source_revision TEXT NOT NULL CHECK (btrim(source_revision) <> ''),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('catalog', 'techdocs', 'kubernetes', 'artifact', 'attachment', 'external')),
  stage TEXT NOT NULL DEFAULT 'available'
    CHECK (stage IN ('available', 'selected', 'retrieved', 'included', 'cited')),
  excluded BOOLEAN NOT NULL DEFAULT FALSE,
  exclusion_reason TEXT,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  authorization_filter_marker TEXT NOT NULL CHECK (btrim(authorization_filter_marker) <> ''),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  stage_revision BIGINT NOT NULL DEFAULT 0 CHECK (stage_revision >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, run_id, source_id, source_revision),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id),
  CHECK ((excluded = FALSE AND exclusion_reason IS NULL)
    OR (excluded = TRUE AND exclusion_reason IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.memory_rebuild_runs (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  rebuild_id TEXT NOT NULL CHECK (btrim(rebuild_id) <> ''),
  collection_name TEXT NOT NULL CHECK (btrim(collection_name) <> ''),
  profile_name TEXT NOT NULL CHECK (btrim(profile_name) <> ''),
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  source_snapshot_revision BIGINT NOT NULL CHECK (source_snapshot_revision >= 0),
  expected_item_count INTEGER NOT NULL CHECK (expected_item_count >= 0),
  completed_item_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_item_count >= 0),
  status TEXT NOT NULL DEFAULT 'index_rebuilding'
    CHECK (status IN ('index_rebuilding', 'complete', 'failed', 'degraded')),
  failure_reason TEXT,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at_utc TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, rebuild_id),
  UNIQUE (tenant_id, collection_name, rebuild_id)
);

CREATE TABLE IF NOT EXISTS public.memory_rebuild_items (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  rebuild_id TEXT NOT NULL CHECK (btrim(rebuild_id) <> ''),
  candidate_id TEXT NOT NULL CHECK (btrim(candidate_id) <> ''),
  principal_ref TEXT NOT NULL CHECK (btrim(principal_ref) <> ''),
  source_revision BIGINT NOT NULL CHECK (source_revision >= 0),
  redacted_text TEXT NOT NULL,
  embedding_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, rebuild_id, candidate_id),
  FOREIGN KEY (tenant_id, rebuild_id)
    REFERENCES public.memory_rebuild_runs (tenant_id, rebuild_id)
);

CREATE TABLE IF NOT EXISTS public.memory_erasure_tombstones (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  candidate_id TEXT NOT NULL CHECK (btrim(candidate_id) <> ''),
  revision BIGINT NOT NULL CHECK (revision >= 0),
  erased_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_voice_sessions (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  voice_session_id TEXT NOT NULL CHECK (btrim(voice_session_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'ended', 'revoked')),
  control_revision BIGINT NOT NULL DEFAULT 0 CHECK (control_revision >= 0),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, voice_session_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_voice_control_signals (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  signal_id TEXT NOT NULL CHECK (btrim(signal_id) <> ''),
  voice_session_id TEXT NOT NULL CHECK (btrim(voice_session_id) <> ''),
  signal TEXT NOT NULL CHECK (signal IN ('steer', 'abort')),
  expected_control_revision BIGINT NOT NULL CHECK (expected_control_revision >= 0),
  issued_by TEXT NOT NULL CHECK (btrim(issued_by) <> ''),
  payload_digest TEXT NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'delivered', 'failed')),
  delivered_at_utc TIMESTAMPTZ,
  failure_reason TEXT,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, signal_id),
  UNIQUE (tenant_id, voice_session_id, signal_id),
  FOREIGN KEY (tenant_id, voice_session_id)
    REFERENCES public.control_plane_voice_sessions (tenant_id, voice_session_id)
);

CREATE TABLE IF NOT EXISTS public.control_plane_notification_dispatches (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  notification_id TEXT NOT NULL CHECK (btrim(notification_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  recipient_principal_id TEXT NOT NULL CHECK (btrim(recipient_principal_id) <> ''),
  channel TEXT NOT NULL CHECK (btrim(channel) <> ''),
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'dispatched', 'delivered', 'failed', 'read')),
  deep_link_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, notification_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE INDEX IF NOT EXISTS run_source_provenance_tenant_run_stage_idx
  ON public.run_source_provenance (tenant_id, run_id, stage, updated_at_utc);
CREATE INDEX IF NOT EXISTS memory_rebuild_runs_tenant_collection_status_idx
  ON public.memory_rebuild_runs (tenant_id, collection_name, status, created_at_utc DESC);
CREATE INDEX IF NOT EXISTS control_plane_voice_signals_session_idx
  ON public.control_plane_voice_control_signals (tenant_id, voice_session_id, created_at_utc DESC);
CREATE INDEX IF NOT EXISTS control_plane_notifications_tenant_recipient_idx
  ON public.control_plane_notification_dispatches
    (tenant_id, recipient_principal_id, updated_at_utc DESC);

SELECT public.enable_tenant_rls('public.run_source_provenance'::regclass);
SELECT public.enable_tenant_rls('public.memory_rebuild_runs'::regclass);
SELECT public.enable_tenant_rls('public.memory_rebuild_items'::regclass);
SELECT public.enable_tenant_rls('public.memory_erasure_tombstones'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_voice_sessions'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_voice_control_signals'::regclass);
SELECT public.enable_tenant_rls('public.control_plane_notification_dispatches'::regclass);

REVOKE ALL ON public.run_source_provenance,
  public.memory_rebuild_runs, public.memory_rebuild_items,
  public.memory_erasure_tombstones,
  public.control_plane_voice_sessions,
  public.control_plane_voice_control_signals,
  public.control_plane_notification_dispatches FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.run_source_provenance,
  public.memory_rebuild_runs, public.memory_rebuild_items,
  public.memory_erasure_tombstones,
  public.control_plane_voice_sessions,
  public.control_plane_voice_control_signals,
  public.control_plane_notification_dispatches TO app_runtime;
