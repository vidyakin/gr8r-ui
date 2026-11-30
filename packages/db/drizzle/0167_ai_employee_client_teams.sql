CREATE TABLE ai_employee_client_teams (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  project_id uuid,
  folder_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE NULLS NOT DISTINCT (workspace_id, company_id, project_id),
  UNIQUE (workspace_id, folder_id),
  FOREIGN KEY (workspace_id, company_id) REFERENCES companies(workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id),
  FOREIGN KEY (workspace_id, folder_id) REFERENCES kb_folders(workspace_id, id)
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employee_client_teams'::regclass);--> statement-breakpoint

ALTER TABLE ai_employees ADD COLUMN client_team_id uuid, ADD COLUMN template_key text,
  ADD CONSTRAINT ai_employees_client_team_fk FOREIGN KEY (workspace_id, client_team_id)
    REFERENCES ai_employee_client_teams(workspace_id, id);--> statement-breakpoint
CREATE UNIQUE INDEX ai_employees_client_team_role_uq ON ai_employees(workspace_id, client_team_id, template_key)
  WHERE archived_at IS NULL;--> statement-breakpoint

-- Проходим всю цепочку для проверки границы, в том числе через папки, скрытые RLS от вызывающего.
CREATE FUNCTION app_ai_client_kb_scope(ws uuid, folder uuid)
RETURNS TABLE(team_id uuid, company_id uuid, project_id uuid, root_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH RECURSIVE ancestry AS (
    SELECT f.id, f.parent_id, ARRAY[f.id] AS trail FROM kb_folders f
    WHERE f.workspace_id = ws AND ws = app_workspace_id() AND f.id = folder
      AND EXISTS (SELECT 1 FROM ai_employee_client_teams t WHERE t.workspace_id = ws)
    UNION ALL
    SELECT f.id, f.parent_id, a.trail || f.id FROM kb_folders f JOIN ancestry a ON f.id = a.parent_id
    WHERE f.workspace_id = ws AND NOT f.id = ANY(a.trail)
  )
  SELECT t.id, t.company_id, t.project_id, t.folder_id
  FROM ancestry a JOIN ai_employee_client_teams t ON t.workspace_id = ws AND t.folder_id = a.id
  ORDER BY cardinality(a.trail) LIMIT 1
$$;--> statement-breakpoint
ALTER FUNCTION app_ai_client_kb_scope(uuid, uuid) OWNER TO app_worker;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app_ai_client_kb_scope(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ai_client_kb_scope(uuid, uuid) TO app_user, app_worker;--> statement-breakpoint

CREATE POLICY ai_client_project ON kb_folders AS RESTRICTIVE FOR ALL TO app_user
  USING (current_setting('app.system', true) IN ('on', 'true') OR NOT EXISTS (
    SELECT 1 FROM app_ai_client_kb_scope(workspace_id, id) s
    WHERE s.project_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM projects p WHERE p.workspace_id = kb_folders.workspace_id AND p.id = s.project_id
    )
  ));--> statement-breakpoint

CREATE FUNCTION app_ai_guard_kb_move() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  old_team uuid;
  new_team uuid;
  root uuid;
BEGIN
  IF TG_TABLE_NAME = 'kb_folders' THEN
    IF OLD.parent_id IS NOT DISTINCT FROM NEW.parent_id THEN RETURN NEW; END IF;
    SELECT s.team_id, s.root_id INTO old_team, root FROM app_ai_client_kb_scope(OLD.workspace_id, OLD.id) s;
    SELECT s.team_id INTO new_team FROM app_ai_client_kb_scope(NEW.workspace_id, NEW.parent_id) s;
    IF OLD.id = root THEN
      RAISE EXCEPTION 'Client knowledge root cannot be moved' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD.folder_id IS NOT DISTINCT FROM NEW.folder_id THEN RETURN NEW; END IF;
    SELECT s.team_id INTO old_team FROM app_ai_client_kb_scope(OLD.workspace_id, OLD.folder_id) s;
    SELECT s.team_id INTO new_team FROM app_ai_client_kb_scope(NEW.workspace_id, NEW.folder_id) s;
  END IF;
  IF old_team IS NOT NULL AND old_team IS DISTINCT FROM new_team THEN
    RAISE EXCEPTION 'Client knowledge cannot be moved outside its team' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER ai_client_folder_move BEFORE UPDATE OF parent_id ON kb_folders FOR EACH ROW EXECUTE FUNCTION app_ai_guard_kb_move();--> statement-breakpoint
CREATE TRIGGER ai_client_item_move BEFORE UPDATE OF folder_id ON kb_items FOR EACH ROW EXECUTE FUNCTION app_ai_guard_kb_move();
