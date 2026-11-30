ALTER TABLE manufactured_items ADD COLUMN revision text NOT NULL DEFAULT '';--> statement-breakpoint
CREATE UNIQUE INDEX manufactured_items_ws_code_revision_uq
  ON manufactured_items (workspace_id, lower(code), lower(revision)) WHERE code <> '';--> statement-breakpoint
DROP INDEX manufactured_items_ws_code_uq;--> statement-breakpoint

ALTER TABLE bom_lines
  ADD COLUMN setup_hours numeric(10,3) NOT NULL DEFAULT 0,
  ADD COLUMN unit_factor numeric(18,6) NOT NULL DEFAULT 1,
  ADD CONSTRAINT bom_lines_setup_hours_chk CHECK (setup_hours >= 0),
  ADD CONSTRAINT bom_lines_unit_factor_chk CHECK (unit_factor > 0);--> statement-breakpoint

CREATE TABLE plm_links (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source text NOT NULL,
  external_id text NOT NULL,
  external_revision text NOT NULL DEFAULT '',
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  matched_by text NOT NULL DEFAULT 'manual',
  matched_rule text,
  external_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plm_links_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT plm_links_external_uq UNIQUE (workspace_id, source, external_id, external_revision, entity_type),
  CONSTRAINT plm_links_matched_by_chk CHECK (matched_by IN ('manual', 'auto'))
);--> statement-breakpoint
CREATE INDEX plm_links_entity_idx ON plm_links (workspace_id, entity_type, entity_id);--> statement-breakpoint
SELECT app_secure_tenant_table('public.plm_links'::regclass);--> statement-breakpoint

CREATE TABLE plm_batches (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  filename text,
  external_batch_id text,
  ecn_number text,
  payload_json jsonb NOT NULL,
  diff_json jsonb,
  mappings_json jsonb,
  summary_json jsonb,
  error_message text,
  created_by uuid,
  applied_by uuid,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plm_batches_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT plm_batches_status_chk CHECK (status IN ('pending', 'applied', 'rejected', 'error'))
);--> statement-breakpoint
CREATE INDEX plm_batches_status_idx ON plm_batches (workspace_id, status, created_at);--> statement-breakpoint
CREATE INDEX plm_batches_external_idx ON plm_batches (workspace_id, source, external_batch_id);--> statement-breakpoint
SELECT app_secure_tenant_table('public.plm_batches'::regclass);--> statement-breakpoint

-- Настройка входит в снимок лицензии для API и воркера. Только явное true включает PLM в тарифе «Полный».
CREATE OR REPLACE FUNCTION app_license_of(ws uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'planId', p.id, 'planKey', p.key, 'planName', p.name, 'planModules', to_jsonb(p.modules), 'planAllModules', p.all_modules,
    'planExpiresAt', l.plan_expires_at, 'isTrial', coalesce(l.is_trial, false),
    'limits', p.limits || coalesce(l.limits, '{}'::jsonb), 'planLimits', p.limits, 'ownLimits', coalesce(l.limits, '{}'::jsonb),
    'plmEnabled', coalesce(w.settings -> 'plmEnabled' = 'true'::jsonb, false),
    'grants', coalesce((SELECT jsonb_agg(jsonb_build_object('module', g.module, 'expiresAt', g.expires_at) ORDER BY g.module) FROM workspace_module_grants g WHERE g.workspace_id = ws), '[]'::jsonb))
  FROM (SELECT ws AS id) ref
  LEFT JOIN workspaces w ON w.id = ref.id
  LEFT JOIN workspace_licenses l ON l.workspace_id = ref.id
  JOIN license_plans p ON p.id = coalesce(l.plan_id, (SELECT id FROM license_plans WHERE is_default))
$$;--> statement-breakpoint

CREATE FUNCTION app_notify_plm_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.access_changed', 'on', true);
  PERFORM pg_notify('erp_access_changed', NEW.id::text);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER workspaces_plm_access_changed AFTER UPDATE OF settings ON workspaces FOR EACH ROW
  WHEN ((OLD.settings -> 'plmEnabled') IS DISTINCT FROM (NEW.settings -> 'plmEnabled'))
  EXECUTE FUNCTION app_notify_plm_access_changed();
