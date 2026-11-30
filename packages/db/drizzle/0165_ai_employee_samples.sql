CREATE TABLE ai_employee_samples (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  title text NOT NULL,
  content text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('tz', 'reply', 'protocol', 'spec')),
  source_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, employee_id) REFERENCES ai_employees(workspace_id, id) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX ai_employee_samples_employee_idx ON ai_employee_samples(workspace_id, employee_id, created_at DESC);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employee_samples'::regclass);
