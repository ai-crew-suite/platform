CREATE TABLE IF NOT EXISTS public.sessions (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  session_key TEXT NOT NULL CHECK (btrim(session_key) <> ''),
  entity_ref TEXT NOT NULL CHECK (btrim(entity_ref) <> ''),
  channel TEXT NOT NULL CHECK (btrim(channel) <> ''),
  thread_id TEXT NOT NULL CHECK (btrim(thread_id) <> ''),
  principal_ref TEXT NOT NULL CHECK (btrim(principal_ref) <> ''),
  session_id TEXT NOT NULL CHECK (btrim(session_id) <> ''),
  status TEXT NOT NULL CHECK (status IN ('idle', 'active', 'archived')),
  active_run_id TEXT,
  compaction_revision BIGINT NOT NULL DEFAULT 0 CHECK (compaction_revision >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, session_key),
  UNIQUE (tenant_id, entity_ref, channel, thread_id, principal_ref, session_id),
  FOREIGN KEY (tenant_id, session_key, active_run_id)
    REFERENCES public.runs (tenant_id, session_key, run_id)
);

CREATE TABLE IF NOT EXISTS public.session_compactions (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  session_key TEXT NOT NULL CHECK (btrim(session_key) <> ''),
  compaction_seq BIGINT NOT NULL CHECK (compaction_seq >= 1),
  checkpoint_id TEXT NOT NULL CHECK (btrim(checkpoint_id) <> ''),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  covered_through_event_seq BIGINT NOT NULL CHECK (covered_through_event_seq >= 0),
  summary_json JSONB NOT NULL,
  source_entry_refs JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, session_key, compaction_seq),
  UNIQUE (tenant_id, session_key, checkpoint_id),
  FOREIGN KEY (tenant_id, session_key)
    REFERENCES public.sessions (tenant_id, session_key)
);

CREATE TABLE IF NOT EXISTS public.artifacts (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  artifact_id TEXT NOT NULL CHECK (btrim(artifact_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_length BIGINT NOT NULL CHECK (byte_length >= 0),
  content_type TEXT NOT NULL CHECK (btrim(content_type) <> ''),
  inline_bytes BYTEA,
  storage_uri TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'staged'
    CHECK (lifecycle_state IN ('staged', 'published', 'expired', 'unavailable')),
  retention_until TIMESTAMPTZ,
  legal_hold BOOLEAN NOT NULL DEFAULT FALSE,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, artifact_id),
  UNIQUE (tenant_id, run_id, sha256),
  UNIQUE (tenant_id, run_id, artifact_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id),
  CHECK (inline_bytes IS NULL OR octet_length(inline_bytes) = byte_length)
);

CREATE TABLE IF NOT EXISTS public.revision_catalog (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  definition_id TEXT NOT NULL CHECK (btrim(definition_id) <> ''),
  revision TEXT NOT NULL CHECK (btrim(revision) <> ''),
  handlers_digest TEXT NOT NULL CHECK (btrim(handlers_digest) <> ''),
  manifest_digest TEXT NOT NULL CHECK (btrim(manifest_digest) <> ''),
  manifest_json JSONB NOT NULL,
  deployment_name TEXT,
  build_id TEXT,
  registered_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, definition_id, revision, handlers_digest)
);

CREATE INDEX IF NOT EXISTS sessions_tenant_status_updated_idx
  ON public.sessions (tenant_id, status, updated_at_utc DESC);
CREATE INDEX IF NOT EXISTS session_compactions_tenant_session_seq_idx
  ON public.session_compactions (tenant_id, session_key, compaction_seq DESC);
CREATE INDEX IF NOT EXISTS artifacts_tenant_run_created_idx
  ON public.artifacts (tenant_id, run_id, created_at_utc DESC);
CREATE INDEX IF NOT EXISTS revision_catalog_tenant_definition_idx
  ON public.revision_catalog (tenant_id, definition_id, registered_at_utc DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'runs_session_tenant_fk'
      AND conrelid = 'public.runs'::regclass
  ) THEN
    ALTER TABLE public.runs ADD CONSTRAINT runs_session_tenant_fk
      FOREIGN KEY (tenant_id, session_key)
      REFERENCES public.sessions (tenant_id, session_key);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'run_milestones_artifact_tenant_fk'
      AND conrelid = 'public.run_milestones'::regclass
  ) THEN
    ALTER TABLE public.run_milestones ADD CONSTRAINT run_milestones_artifact_tenant_fk
      FOREIGN KEY (tenant_id, run_id, artifact_ref)
      REFERENCES public.artifacts (tenant_id, run_id, artifact_id);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.guard_session_compaction_sequence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_revision BIGINT;
BEGIN
  SELECT compaction_revision INTO current_revision
  FROM public.sessions
  WHERE tenant_id = NEW.tenant_id AND session_key = NEW.session_key
  FOR UPDATE;
  IF NOT FOUND OR NEW.compaction_seq <> current_revision + 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'late_unreconciled_fact';
  END IF;
  UPDATE public.sessions
  SET compaction_revision = NEW.compaction_seq, updated_at_utc = clock_timestamp()
  WHERE tenant_id = NEW.tenant_id AND session_key = NEW.session_key;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.guard_session_compaction_revision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.compaction_revision < OLD.compaction_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'late_unreconciled_fact';
  END IF;
  IF NEW.compaction_revision > OLD.compaction_revision
     AND (
       NEW.compaction_revision <> OLD.compaction_revision + 1
       OR NOT EXISTS (
         SELECT 1 FROM public.session_compactions
         WHERE tenant_id = NEW.tenant_id
           AND session_key = NEW.session_key
           AND compaction_seq = NEW.compaction_revision
       )
     ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'late_unreconciled_fact';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS session_compactions_sequence_guard ON public.session_compactions;
CREATE TRIGGER session_compactions_sequence_guard
  AFTER INSERT ON public.session_compactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_session_compaction_sequence();
DROP TRIGGER IF EXISTS sessions_compaction_revision_guard ON public.sessions;
CREATE TRIGGER sessions_compaction_revision_guard
  BEFORE UPDATE OF compaction_revision ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_session_compaction_revision();
DROP TRIGGER IF EXISTS session_compactions_append_only ON public.session_compactions;
CREATE TRIGGER session_compactions_append_only
  BEFORE UPDATE OR DELETE ON public.session_compactions
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();

SELECT public.enable_tenant_rls('public.sessions'::regclass);
SELECT public.enable_tenant_rls('public.session_compactions'::regclass);
SELECT public.enable_tenant_rls('public.artifacts'::regclass);
SELECT public.enable_tenant_rls('public.revision_catalog'::regclass);
