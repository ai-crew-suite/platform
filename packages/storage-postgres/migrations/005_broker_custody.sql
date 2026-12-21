CREATE TABLE IF NOT EXISTS public.connections (
  tenant_id TEXT NOT NULL CHECK (
    btrim(tenant_id) <> '' AND tenant_id = btrim(tenant_id)
  ),
  connection_id TEXT NOT NULL CHECK (
    btrim(connection_id) <> '' AND connection_id = btrim(connection_id)
  ),
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user', 'service')),
  principal_id TEXT NOT NULL CHECK (
    btrim(principal_id) <> '' AND principal_id = btrim(principal_id)
  ),
  provider_instance_id TEXT NOT NULL CHECK (
    btrim(provider_instance_id) <> '' AND provider_instance_id = btrim(provider_instance_id)
  ),
  provider_account_id TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'connected', 'insufficient_permission', 'expired', 'revoked', 'reconnect_required'
  )),
  granted_permissions JSONB NOT NULL,
  generation BIGINT NOT NULL CHECK (generation >= 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, connection_id)
);

ALTER TABLE public.connections
  ALTER COLUMN provider_account_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.connections
    WHERE principal_kind = 'user'
      AND (
        provider_account_id IS NULL
        OR provider_account_id = ''
        OR provider_account_id <> btrim(provider_account_id)
      )
  ) THEN
    RAISE EXCEPTION
      'connections contains invalid user provider account identity';
  END IF;
END
$$;

DO $$
DECLARE
  constraint_record RECORD;
BEGIN
  FOR constraint_record IN
    SELECT constraint_name
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'connections'
      AND constraint_type = 'UNIQUE'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.connections DROP CONSTRAINT %I',
      constraint_record.constraint_name
    );
  END LOOP;
END
$$;

UPDATE public.connections
SET provider_account_id = NULL
WHERE principal_kind = 'service'
  AND provider_account_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.connections
    GROUP BY tenant_id, principal_kind, principal_id,
             provider_instance_id, provider_account_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'connections contains duplicate complete identities';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.connections'::regclass
      AND conname = 'connections_provider_account_identity_check'
  ) THEN
    ALTER TABLE public.connections
      ADD CONSTRAINT connections_provider_account_identity_check
      CHECK (
        (
          principal_kind = 'user'
          AND provider_account_id IS NOT NULL
          AND provider_account_id = btrim(provider_account_id)
          AND provider_account_id <> ''
        )
        OR
        (
          principal_kind = 'service'
          AND provider_account_id IS NULL
        )
      );
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS connections_complete_identity_uidx
  ON public.connections (
    tenant_id,
    principal_kind,
    principal_id,
    provider_instance_id,
    provider_account_id
  ) NULLS NOT DISTINCT;

CREATE INDEX IF NOT EXISTS connections_tenant_principal_status_idx
  ON public.connections (tenant_id, principal_id, status);

SELECT public.enable_tenant_rls('public.connections'::regclass);

REVOKE ALL ON public.connections FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_runtime;
REVOKE ALL ON public.runs, public.run_admission_idempotency,
  public.run_milestones, public.run_events, public.sessions,
  public.session_compactions, public.artifacts, public.revision_catalog,
  public.finops_ledger, public.audit_log FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.runs TO app_runtime;
GRANT SELECT, INSERT ON public.run_admission_idempotency,
  public.run_milestones, public.run_events, public.session_compactions,
  public.artifacts, public.revision_catalog, public.finops_ledger,
  public.audit_log TO app_runtime;
GRANT UPDATE (worm_protected_at, worm_receipt_id)
  ON public.audit_log TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.sessions TO app_runtime;
