CREATE TABLE IF NOT EXISTS public.finops_ledger (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  logical_run_id TEXT NOT NULL CHECK (btrim(logical_run_id) <> ''),
  entry_id TEXT NOT NULL DEFAULT gen_random_uuid()::TEXT,
  reservation_id TEXT NOT NULL CHECK (btrim(reservation_id) <> ''),
  settlement_id TEXT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('reservation', 'settlement', 'release')),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  estimated_cost NUMERIC(20, 8),
  settled_cost NUMERIC(20, 8),
  reserved_amount NUMERIC(20, 8),
  amount_micros NUMERIC(38, 0),
  input_tokens BIGINT,
  output_tokens BIGINT,
  max_tokens BIGINT,
  steps BIGINT NOT NULL DEFAULT 0 CHECK (steps >= 0),
  elapsed_wall_clock_ms BIGINT NOT NULL DEFAULT 0 CHECK (elapsed_wall_clock_ms >= 0),
  fan_out_width BIGINT NOT NULL DEFAULT 0 CHECK (fan_out_width >= 0),
  concurrent_calls BIGINT NOT NULL DEFAULT 0 CHECK (concurrent_calls >= 0),
  attempts BIGINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  usage_status TEXT CHECK (usage_status IN ('REPORTED', 'ESTIMATED', 'UNKNOWN')),
  unknown_usage BOOLEAN NOT NULL DEFAULT FALSE,
  rate_card_version TEXT,
  rate_card_snapshot JSONB,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, logical_run_id, entry_id),
  UNIQUE (tenant_id, logical_run_id, reservation_id, entry_type),
  UNIQUE (tenant_id, logical_run_id, settlement_id),
  FOREIGN KEY (tenant_id, logical_run_id)
    REFERENCES public.runs (tenant_id, logical_run_id),
  CHECK (
    (entry_type = 'reservation' AND estimated_cost IS NOT NULL AND reserved_amount IS NOT NULL)
    OR (entry_type = 'settlement' AND usage_status IS NOT NULL)
    OR entry_type = 'release'
  ),
  CHECK (
    (usage_status = 'UNKNOWN' AND input_tokens IS NULL AND output_tokens IS NULL AND settled_cost IS NULL)
    OR usage_status IS DISTINCT FROM 'UNKNOWN'
  )
);

CREATE TABLE IF NOT EXISTS public.audit_log (
  tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
  audit_id TEXT NOT NULL CHECK (btrim(audit_id) <> ''),
  event_type TEXT NOT NULL CHECK (btrim(event_type) <> ''),
  occurred_at TIMESTAMPTZ NOT NULL,
  durable_recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  worm_protected_at TIMESTAMPTZ,
  worm_receipt_id TEXT,
  run_id TEXT,
  session_key TEXT,
  payload_json JSONB NOT NULL,
  PRIMARY KEY (tenant_id, audit_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.runs (tenant_id, run_id),
  FOREIGN KEY (tenant_id, session_key) REFERENCES public.sessions (tenant_id, session_key),
  CHECK ((worm_protected_at IS NULL) = (worm_receipt_id IS NULL)),
  CHECK (worm_protected_at IS NULL OR worm_protected_at >= durable_recorded_at)
);

CREATE INDEX IF NOT EXISTS finops_ledger_tenant_logical_created_idx
  ON public.finops_ledger (tenant_id, logical_run_id, created_at_utc);
CREATE INDEX IF NOT EXISTS finops_ledger_tenant_run_type_created_idx
  ON public.finops_ledger (tenant_id, logical_run_id, entry_type, created_at_utc);
CREATE INDEX IF NOT EXISTS audit_log_tenant_recorded_idx
  ON public.audit_log (tenant_id, durable_recorded_at DESC, audit_id);

CREATE OR REPLACE FUNCTION public.guard_finops_currency()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  prior_currency TEXT;
BEGIN
  PERFORM 1 FROM public.runs
  WHERE tenant_id = NEW.tenant_id AND logical_run_id = NEW.logical_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'finops_run_parent_missing';
  END IF;
  SELECT currency INTO prior_currency
  FROM public.finops_ledger
  WHERE tenant_id = NEW.tenant_id AND logical_run_id = NEW.logical_run_id
  LIMIT 1;
  IF prior_currency IS NOT NULL AND prior_currency <> NEW.currency THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'FINOPS_CURRENCY_MISMATCH';
  END IF;
  RETURN NEW;
END
$$;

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
    NEW.durable_recorded_at, NEW.run_id, NEW.session_key, NEW.payload_json
  ) IS DISTINCT FROM ROW(
    OLD.tenant_id, OLD.audit_id, OLD.event_type, OLD.occurred_at,
    OLD.durable_recorded_at, OLD.run_id, OLD.session_key, OLD.payload_json
  ) OR OLD.worm_protected_at IS NOT NULL OR OLD.worm_receipt_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'append-only';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS finops_ledger_currency_guard ON public.finops_ledger;
CREATE TRIGGER finops_ledger_currency_guard
  BEFORE INSERT ON public.finops_ledger
  FOR EACH ROW EXECUTE FUNCTION public.guard_finops_currency();
DROP TRIGGER IF EXISTS finops_ledger_append_only ON public.finops_ledger;
CREATE TRIGGER finops_ledger_append_only
  BEFORE UPDATE OR DELETE ON public.finops_ledger
  FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_mutation();
DROP TRIGGER IF EXISTS audit_log_append_only ON public.audit_log;
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_mutation();

SELECT public.enable_tenant_rls('public.finops_ledger'::regclass);
SELECT public.enable_tenant_rls('public.audit_log'::regclass);
