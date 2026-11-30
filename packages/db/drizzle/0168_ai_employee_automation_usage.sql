ALTER TABLE ai_employee_runs ADD COLUMN company_id uuid, ADD COLUMN department_id uuid;--> statement-breakpoint
UPDATE ai_employee_runs r SET company_id = e.company_id
  FROM ai_employees e WHERE e.workspace_id = r.workspace_id AND e.id = r.employee_id;--> statement-breakpoint
CREATE INDEX ai_employee_runs_period_idx ON ai_employee_runs(workspace_id, created_at);--> statement-breakpoint

CREATE TABLE ai_employee_flow_invocations (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  flow_run_id uuid NOT NULL,
  node_id text NOT NULL,
  output jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, flow_run_id, node_id),
  FOREIGN KEY (workspace_id, flow_run_id) REFERENCES flow_runs(workspace_id, id) ON DELETE CASCADE
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employee_flow_invocations'::regclass);
--> statement-breakpoint
-- Названия защищённых источников в журнале наследуют доступ к записи БЗ.
CREATE POLICY kb_record_events ON events AS RESTRICTIVE FOR SELECT TO app_user
  USING (
    entity NOT IN ('kb_item', 'kb_folder')
    OR type IN ('kb_item.deleted', 'kb_folder.deleted')
    OR (entity = 'kb_item' AND EXISTS (
      SELECT 1 FROM kb_items i WHERE i.workspace_id = events.workspace_id AND i.id = events.record_id
    ))
    OR (entity = 'kb_folder' AND EXISTS (
      SELECT 1 FROM kb_folders f WHERE f.workspace_id = events.workspace_id AND f.id = events.record_id
    ))
  );
