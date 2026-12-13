CREATE TABLE IF NOT EXISTS public.session_transcript_entries (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  session_key TEXT NOT NULL CHECK (btrim(session_key) <> ''),
  entry_id TEXT NOT NULL CHECK (btrim(entry_id) <> ''),
  parent_entry_id TEXT,
  run_id TEXT,
  branch TEXT NOT NULL CHECK (btrim(branch) <> ''),
  node TEXT NOT NULL CHECK (btrim(node) <> ''),
  sequence BIGINT NOT NULL CHECK (sequence >= 1),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  entry_type TEXT NOT NULL CHECK (btrim(entry_type) <> ''),
  payload_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, session_key, entry_id),
  UNIQUE (tenant_id, session_key, branch, sequence),
  FOREIGN KEY (tenant_id, session_key)
    REFERENCES public.sessions (tenant_id, session_key),
  FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.runs (tenant_id, run_id),
  FOREIGN KEY (tenant_id, session_key, parent_entry_id)
    REFERENCES public.session_transcript_entries (tenant_id, session_key, entry_id)
);

CREATE INDEX IF NOT EXISTS session_transcript_tenant_session_sequence_idx
  ON public.session_transcript_entries (tenant_id, session_key, branch, sequence);

CREATE OR REPLACE FUNCTION public.guard_session_transcript_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  latest_sequence BIGINT;
BEGIN
  SELECT MAX(sequence) INTO latest_sequence
  FROM public.session_transcript_entries
  WHERE tenant_id = NEW.tenant_id
    AND session_key = NEW.session_key
    AND branch = NEW.branch;
  IF NEW.sequence <> COALESCE(latest_sequence, 0) + 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'transcript_sequence_conflict';
  END IF;
  IF NEW.parent_entry_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.session_transcript_entries
      WHERE tenant_id = NEW.tenant_id
        AND session_key = NEW.session_key
        AND entry_id = NEW.parent_entry_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'transcript_parent_conflict';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS session_transcript_sequence_guard
  ON public.session_transcript_entries;
CREATE TRIGGER session_transcript_sequence_guard
  BEFORE INSERT ON public.session_transcript_entries
  FOR EACH ROW EXECUTE FUNCTION public.guard_session_transcript_insert();
DROP TRIGGER IF EXISTS session_transcript_append_only
  ON public.session_transcript_entries;
CREATE TRIGGER session_transcript_append_only
  BEFORE UPDATE OR DELETE ON public.session_transcript_entries
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();

SELECT public.enable_tenant_rls('public.session_transcript_entries'::regclass);

ALTER TABLE public.audit_log ADD COLUMN IF NOT EXISTS actor_kind TEXT;
ALTER TABLE public.audit_log ADD COLUMN IF NOT EXISTS actor_id TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.audit_log
    WHERE actor_kind IS NULL OR btrim(actor_kind) = ''
       OR actor_id IS NULL OR btrim(actor_id) = ''
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'audit_log contains unattributed legacy rows';
  END IF;
END
$$;

ALTER TABLE public.audit_log ALTER COLUMN actor_kind SET NOT NULL;
ALTER TABLE public.audit_log ALTER COLUMN actor_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_log_actor_valid'
      AND conrelid = 'public.audit_log'::regclass
  ) THEN
    ALTER TABLE public.audit_log ADD CONSTRAINT audit_log_actor_valid
      CHECK (
        actor_kind IN ('user', 'service')
        AND btrim(actor_id) <> ''
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.guard_audit_attribution()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.actor_kind NOT IN ('user', 'service')
     OR NEW.actor_id IS NULL OR btrim(NEW.actor_id) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'audit_attribution_required';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS audit_log_attribution_guard ON public.audit_log;
CREATE TRIGGER audit_log_attribution_guard
  BEFORE INSERT ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_attribution();

CREATE OR REPLACE FUNCTION public.guard_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'append-only';
  END IF;
  IF ROW(
    NEW.tenant_id, NEW.audit_id, NEW.event_type, NEW.occurred_at,
    NEW.durable_recorded_at, NEW.run_id, NEW.session_key, NEW.payload_json,
    NEW.actor_kind, NEW.actor_id
  ) IS DISTINCT FROM ROW(
    OLD.tenant_id, OLD.audit_id, OLD.event_type, OLD.occurred_at,
    OLD.durable_recorded_at, OLD.run_id, OLD.session_key, OLD.payload_json,
    OLD.actor_kind, OLD.actor_id
  ) OR OLD.worm_protected_at IS NOT NULL OR OLD.worm_receipt_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'append-only';
  END IF;
  RETURN NEW;
END
$$;

GRANT SELECT, INSERT ON public.session_transcript_entries TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.memory_candidates TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vector_collections,
  public.vector_chunks, public.history_search, public.erasure_requests TO app_runtime;
GRANT SELECT, INSERT ON public.legal_holds TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.audit_archive_outbox
  TO app_runtime, token_broker;
GRANT USAGE, SELECT ON SEQUENCE public.audit_archive_outbox_outbox_seq_seq
  TO app_runtime, token_broker;
GRANT UPDATE, DELETE ON public.artifacts TO app_runtime;
GRANT SELECT ON public.retention_policies TO app_runtime;
