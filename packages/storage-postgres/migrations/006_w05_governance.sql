CREATE TABLE IF NOT EXISTS public.run_event_abandonments (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  seq_from BIGINT NOT NULL CHECK (seq_from >= 1),
  seq_to BIGINT NOT NULL CHECK (seq_to >= seq_from),
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  recorded_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, run_id, seq_from, seq_to),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.audit_archive_outbox (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  audit_id TEXT NOT NULL CHECK (btrim(audit_id) <> ''),
  outbox_seq BIGSERIAL,
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'delivering', 'confirmed', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  worm_receipt_id TEXT,
  worm_protected_at TIMESTAMPTZ,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, audit_id),
  FOREIGN KEY (tenant_id, audit_id)
    REFERENCES public.audit_log (tenant_id, audit_id)
);

CREATE TABLE IF NOT EXISTS public.retention_policies (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  policy_name TEXT NOT NULL CHECK (btrim(policy_name) <> ''),
  policy_version TEXT NOT NULL CHECK (btrim(policy_version) <> ''),
  class_name TEXT NOT NULL CHECK (btrim(class_name) <> ''),
  ttl_seconds BIGINT NOT NULL CHECK (ttl_seconds >= 0),
  minimum_floor_seconds BIGINT NOT NULL DEFAULT 0 CHECK (minimum_floor_seconds >= 0),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, policy_name, policy_version, class_name)
);

CREATE TABLE IF NOT EXISTS public.legal_holds (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  hold_id TEXT NOT NULL CHECK (btrim(hold_id) <> ''),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('run', 'session', 'artifact', 'audit', 'memory')),
  subject_id TEXT NOT NULL CHECK (btrim(subject_id) <> ''),
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  released_at_utc TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, hold_id),
  UNIQUE (tenant_id, subject_type, subject_id, hold_id)
);

CREATE TABLE IF NOT EXISTS public.erasure_requests (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  request_id TEXT NOT NULL CHECK (btrim(request_id) <> ''),
  principal_ref TEXT NOT NULL CHECK (btrim(principal_ref) <> ''),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'held_exception')),
  hold_count INTEGER NOT NULL DEFAULT 0 CHECK (hold_count >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at_utc TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, request_id)
);

CREATE TABLE IF NOT EXISTS public.memory_candidates (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  candidate_id TEXT NOT NULL CHECK (btrim(candidate_id) <> ''),
  scope_key TEXT NOT NULL CHECK (btrim(scope_key) <> ''),
  memory_type TEXT NOT NULL CHECK (memory_type IN ('Policy', 'Preference', 'Fact', 'Episodic', 'Trace')),
  provenance TEXT NOT NULL CHECK (provenance IN ('USER_EXPLICIT', 'AGENT_SYNTHESIZED_INTERNAL', 'UNTRUSTED_EXTERNAL_DATA')),
  status TEXT NOT NULL CHECK (status IN ('quarantined', 'provisional', 'promoted', 'suppressed', 'pending_deletion')),
  text_redacted TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  policy_version TEXT NOT NULL CHECK (btrim(policy_version) <> ''),
  source_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  remote_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (remote_status IN ('pending', 'failed_write', 'reconciliation_required', 'complete')),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, candidate_id),
  UNIQUE (tenant_id, scope_key, candidate_id)
);

CREATE TABLE IF NOT EXISTS public.vector_collections (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  collection_name TEXT NOT NULL CHECK (btrim(collection_name) <> ''),
  profile_name TEXT NOT NULL CHECK (btrim(profile_name) <> ''),
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  collection_version INTEGER NOT NULL DEFAULT 1 CHECK (collection_version >= 1),
  rebuild_status TEXT NOT NULL DEFAULT 'ready'
    CHECK (rebuild_status IN ('ready', 'index_rebuilding', 'degraded')),
  PRIMARY KEY (tenant_id, collection_name),
  UNIQUE (tenant_id, collection_name, profile_name, dimensions, collection_version)
);

CREATE TABLE IF NOT EXISTS public.vector_chunks (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  collection_name TEXT NOT NULL CHECK (btrim(collection_name) <> ''),
  chunk_id TEXT NOT NULL CHECK (btrim(chunk_id) <> ''),
  principal_ref TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  redacted_text TEXT NOT NULL,
  ordinality INTEGER NOT NULL CHECK (ordinality >= 0),
  acl JSONB NOT NULL DEFAULT '[]'::jsonb,
  tombstone BOOLEAN NOT NULL DEFAULT FALSE,
  embedding_json JSONB,
  embedding vector,
  PRIMARY KEY (tenant_id, collection_name, chunk_id),
  FOREIGN KEY (tenant_id, collection_name)
    REFERENCES public.vector_collections (tenant_id, collection_name)
);

CREATE TABLE IF NOT EXISTS public.history_search (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  principal_ref TEXT NOT NULL,
  search_id TEXT NOT NULL CHECK (btrim(search_id) <> ''),
  run_id TEXT,
  session_key TEXT,
  allowlisted_text TEXT NOT NULL,
  search_tsv tsvector,
  PRIMARY KEY (tenant_id, search_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id),
  FOREIGN KEY (tenant_id, session_key) REFERENCES public.sessions (tenant_id, session_key)
);

CREATE INDEX IF NOT EXISTS history_search_tenant_principal_idx
  ON public.history_search (tenant_id, principal_ref);
CREATE INDEX IF NOT EXISTS vector_chunks_tenant_collection_source_idx
  ON public.vector_chunks (tenant_id, collection_name, source_id, ordinality);

ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS artifact_id TEXT;
ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS session_key TEXT;
ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS classification TEXT NOT NULL DEFAULT 'internal';
ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS key_version TEXT;
ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS provenance JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.artifacts ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;
ALTER TABLE public.artifacts ALTER COLUMN inline_bytes DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.guard_legal_hold_before_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  held BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.legal_holds
    WHERE tenant_id = OLD.tenant_id
      AND active = TRUE
      AND subject_id IN (OLD.artifact_id, OLD.run_id, OLD.session_key)
  ) INTO held;
  IF held THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'LEGAL_HOLD_BLOCKS_ERASURE';
  END IF;
  RETURN OLD;
END
$$;

DROP TRIGGER IF EXISTS run_event_abandonments_append_only ON public.run_event_abandonments;
CREATE TRIGGER run_event_abandonments_append_only
  BEFORE UPDATE OR DELETE ON public.run_event_abandonments
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();

DROP TRIGGER IF EXISTS artifacts_legal_hold_guard ON public.artifacts;
CREATE TRIGGER artifacts_legal_hold_guard
  BEFORE DELETE ON public.artifacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_legal_hold_before_delete();

SELECT public.enable_tenant_rls('public.run_event_abandonments'::regclass);
SELECT public.enable_tenant_rls('public.audit_archive_outbox'::regclass);
SELECT public.enable_tenant_rls('public.retention_policies'::regclass);
SELECT public.enable_tenant_rls('public.legal_holds'::regclass);
SELECT public.enable_tenant_rls('public.erasure_requests'::regclass);
SELECT public.enable_tenant_rls('public.memory_candidates'::regclass);
SELECT public.enable_tenant_rls('public.vector_collections'::regclass);
SELECT public.enable_tenant_rls('public.vector_chunks'::regclass);
SELECT public.enable_tenant_rls('public.history_search'::regclass);
