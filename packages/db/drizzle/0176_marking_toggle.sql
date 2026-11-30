-- Настройка включения маркировки «Честный ЗНАК» входит в снимок лицензии (как plmEnabled).
-- На тарифе «Полный» маркировка выключена по умолчанию и включается переключателем в «Настройки → Производство».
CREATE OR REPLACE FUNCTION app_license_of(ws uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'planId', p.id, 'planKey', p.key, 'planName', p.name, 'planModules', to_jsonb(p.modules), 'planAllModules', p.all_modules,
    'planExpiresAt', l.plan_expires_at, 'isTrial', coalesce(l.is_trial, false),
    'limits', p.limits || coalesce(l.limits, '{}'::jsonb), 'planLimits', p.limits, 'ownLimits', coalesce(l.limits, '{}'::jsonb),
    'plmEnabled', coalesce(w.settings -> 'plmEnabled' = 'true'::jsonb, false),
    'markingEnabled', coalesce(w.settings -> 'markingEnabled' = 'true'::jsonb, false),
    'grants', coalesce((SELECT jsonb_agg(jsonb_build_object('module', g.module, 'expiresAt', g.expires_at) ORDER BY g.module) FROM workspace_module_grants g WHERE g.workspace_id = ws), '[]'::jsonb))
  FROM (SELECT ws AS id) ref
  LEFT JOIN workspaces w ON w.id = ref.id
  LEFT JOIN workspace_licenses l ON l.workspace_id = ref.id
  JOIN license_plans p ON p.id = coalesce(l.plan_id, (SELECT id FROM license_plans WHERE is_default))
$$;--> statement-breakpoint

CREATE TRIGGER workspaces_marking_access_changed AFTER UPDATE OF settings ON workspaces FOR EACH ROW
  WHEN ((OLD.settings -> 'markingEnabled') IS DISTINCT FROM (NEW.settings -> 'markingEnabled'))
  EXECUTE FUNCTION app_notify_plm_access_changed();
