CREATE TABLE IF NOT EXISTS public.runs (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  logical_run_id TEXT NOT NULL CHECK (btrim(logical_run_id) <> ''),
  initiator_id TEXT NOT NULL CHECK (btrim(initiator_id) <> ''),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  request_payload_digest TEXT NOT NULL,
  run_identity JSONB NOT NULL,
  approval_state JSONB NOT NULL,
  policy_snapshot JSONB NOT NULL,
  pinned_manifest_ref TEXT NOT NULL,
  session_key TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'accepted_locally', 'dispatching', 'dispatch_outcome_unknown',
    'dispatch_confirmed', 'running', 'waiting_for_human_or_reauth',
    'result_produced', 'result_committed', 'reconciliation_required',
    'completed', 'failed', 'cancelled', 'timed_out'
  )),
  temporal_workflow_id TEXT,
  temporal_run_id TEXT,
  current_step_id TEXT,
  last_event_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
  last_milestone_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_milestone_seq >= 0),
  terminal_outcome TEXT CHECK (terminal_outcome IN ('completed', 'failed', 'cancelled', 'timed_out')),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, run_id),
  UNIQUE (tenant_id, logical_run_id),
  UNIQUE (tenant_id, session_key, run_id),
  CHECK (
    (status IN ('completed', 'failed', 'cancelled', 'timed_out') AND terminal_outcome = status)
    OR (status NOT IN ('completed', 'failed', 'cancelled', 'timed_out') AND terminal_outcome IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.run_admission_idempotency (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  initiator_id TEXT NOT NULL CHECK (btrim(initiator_id) <> ''),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  request_payload_digest TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, initiator_id, idempotency_key),
  UNIQUE (tenant_id, run_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.run_milestones (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  milestone_name TEXT NOT NULL CHECK (btrim(milestone_name) <> ''),
  recorded_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  artifact_ref TEXT,
  PRIMARY KEY (tenant_id, run_id, seq),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.run_events (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  run_id TEXT NOT NULL CHECK (btrim(run_id) <> ''),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  event_version SMALLINT NOT NULL CHECK (event_version >= 1),
  event_id TEXT NOT NULL CHECK (btrim(event_id) <> ''),
  logical_run_id TEXT NOT NULL CHECK (btrim(logical_run_id) <> ''),
  timestamp_utc TIMESTAMPTZ NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('run', 'step', 'agent', 'approval', 'budget', 'author', 'sequence')),
  event_type TEXT NOT NULL CHECK (btrim(event_type) <> ''),
  occurrence_id TEXT,
  step_id TEXT,
  payload_json JSONB NOT NULL,
  PRIMARY KEY (tenant_id, run_id, seq),
  UNIQUE (tenant_id, run_id, event_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id)
);

CREATE INDEX IF NOT EXISTS runs_tenant_created_listing_idx
  ON public.runs (tenant_id, created_at_utc DESC, logical_run_id DESC);
CREATE INDEX IF NOT EXISTS run_events_tenant_run_seq_idx
  ON public.run_events (tenant_id, run_id, seq ASC);
CREATE INDEX IF NOT EXISTS run_milestones_tenant_run_seq_idx
  ON public.run_milestones (tenant_id, run_id, seq ASC);

CREATE OR REPLACE FUNCTION public.guard_run_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.projection_reconcile', true) = 'true' THEN
    IF ROW(
      NEW.tenant_id, NEW.run_id, NEW.logical_run_id, NEW.initiator_id,
      NEW.idempotency_key, NEW.request_payload_digest, NEW.run_identity,
      NEW.approval_state, NEW.policy_snapshot, NEW.pinned_manifest_ref,
      NEW.session_key
    ) IS DISTINCT FROM ROW(
      OLD.tenant_id, OLD.run_id, OLD.logical_run_id, OLD.initiator_id,
      OLD.idempotency_key, OLD.request_payload_digest, OLD.run_identity,
      OLD.approval_state, OLD.policy_snapshot, OLD.pinned_manifest_ref,
      OLD.session_key
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'application_owned_run_fields';
    END IF;
  END IF;

  IF OLD.temporal_run_id IS NOT NULL
     AND NEW.temporal_run_id IS DISTINCT FROM OLD.temporal_run_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stale_physical_run';
  END IF;
  IF OLD.status IN ('completed', 'failed', 'cancelled', 'timed_out')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'already_terminal';
  END IF;
  IF NEW.last_event_seq < OLD.last_event_seq THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'late_unreconciled_fact';
  END IF;
  IF NEW.last_event_seq > OLD.last_event_seq AND NOT EXISTS (
    SELECT 1 FROM public.run_events
    WHERE tenant_id = NEW.tenant_id
      AND run_id = NEW.run_id
      AND seq = NEW.last_event_seq
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'run_event_sequence_conflict';
  END IF;
  NEW.updated_at_utc := clock_timestamp();
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS runs_projection_guard ON public.runs;
CREATE TRIGGER runs_projection_guard
  BEFORE UPDATE ON public.runs
  FOR EACH ROW EXECUTE FUNCTION public.guard_run_projection();

CREATE OR REPLACE FUNCTION public.guard_run_event_sequence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_seq BIGINT;
  current_logical_run_id TEXT;
BEGIN
  SELECT last_event_seq, logical_run_id
    INTO current_seq, current_logical_run_id
  FROM public.runs
  WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id
  FOR UPDATE;
  IF NOT FOUND OR NEW.seq <> current_seq + 1
     OR NEW.logical_run_id <> current_logical_run_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'run_event_sequence_conflict';
  END IF;
  UPDATE public.runs
  SET last_event_seq = NEW.seq
  WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.reject_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'append-only';
END
$$;

CREATE OR REPLACE FUNCTION public.guard_run_milestone_sequence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  latest_seq BIGINT;
BEGIN
  SELECT last_milestone_seq INTO latest_seq
  FROM public.runs
  WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'run_milestone_parent_missing';
  END IF;
  IF NEW.seq <> latest_seq + 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'run_milestone_sequence_conflict';
  END IF;
  UPDATE public.runs
  SET last_milestone_seq = NEW.seq
  WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS run_events_sequence_guard ON public.run_events;
CREATE TRIGGER run_events_sequence_guard
  AFTER INSERT ON public.run_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_run_event_sequence();
DROP TRIGGER IF EXISTS run_events_append_only ON public.run_events;
CREATE TRIGGER run_events_append_only
  BEFORE UPDATE OR DELETE ON public.run_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();
DROP TRIGGER IF EXISTS run_milestones_sequence_guard ON public.run_milestones;
CREATE TRIGGER run_milestones_sequence_guard
  BEFORE INSERT ON public.run_milestones
  FOR EACH ROW EXECUTE FUNCTION public.guard_run_milestone_sequence();
DROP TRIGGER IF EXISTS run_milestones_append_only ON public.run_milestones;
CREATE TRIGGER run_milestones_append_only
  BEFORE UPDATE OR DELETE ON public.run_milestones
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();

SELECT public.enable_tenant_rls('public.runs'::regclass);
SELECT public.enable_tenant_rls('public.run_admission_idempotency'::regclass);
SELECT public.enable_tenant_rls('public.run_milestones'::regclass);
SELECT public.enable_tenant_rls('public.run_events'::regclass);
