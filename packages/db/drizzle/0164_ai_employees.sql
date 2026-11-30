CREATE TABLE ai_employees (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  role_title text NOT NULL,
  avatar text NOT NULL DEFAULT '',
  model_profile_id uuid NOT NULL,
  company_id uuid,
  project_id uuid,
  department_ids uuid[] NOT NULL DEFAULT '{}',
  kb_folder_ids uuid[] NOT NULL DEFAULT '{}',
  allowed_tools text[] NOT NULL DEFAULT '{}',
  current_version_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, model_profile_id) REFERENCES ai_model_profiles(workspace_id, id),
  FOREIGN KEY (workspace_id, company_id) REFERENCES companies(workspace_id, id) ON DELETE SET NULL (company_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id) ON DELETE SET NULL (project_id)
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employees'::regclass);--> statement-breakpoint

CREATE TABLE ai_employee_versions (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  version_num integer NOT NULL CHECK (version_num > 0),
  system_prompt text NOT NULL,
  output_schema_kind text NOT NULL CHECK (output_schema_kind IN ('answer', 'tz', 'protocol', 'tasks_proposal', 'client_reply', 'analysis')),
  style_profile_json jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, employee_id, id),
  UNIQUE (workspace_id, employee_id, version_num),
  FOREIGN KEY (workspace_id, employee_id) REFERENCES ai_employees(workspace_id, id) ON DELETE CASCADE
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employee_versions'::regclass);--> statement-breakpoint
REVOKE UPDATE, DELETE ON ai_employee_versions FROM app_user;--> statement-breakpoint
ALTER TABLE ai_employees ADD CONSTRAINT ai_employees_current_version_fk
  FOREIGN KEY (workspace_id, id, current_version_id) REFERENCES ai_employee_versions(workspace_id, employee_id, id);--> statement-breakpoint

ALTER TABLE ai_agent_sessions ADD COLUMN employee_id uuid, ADD COLUMN employee_version_id uuid,
  ADD CONSTRAINT ai_agent_sessions_employee_version_fk FOREIGN KEY (workspace_id, employee_id, employee_version_id)
    REFERENCES ai_employee_versions(workspace_id, employee_id, id),
  ADD CONSTRAINT ai_agent_sessions_employee_version_check CHECK ((employee_id IS NULL) = (employee_version_id IS NULL));--> statement-breakpoint
ALTER TABLE ai_agent_messages ADD COLUMN employee_sources jsonb;--> statement-breakpoint
ALTER TABLE ai_employee_runs ADD CONSTRAINT ai_employee_runs_employee_version_fk
  FOREIGN KEY (workspace_id, employee_id, version_id) REFERENCES ai_employee_versions(workspace_id, employee_id, id),
  ADD CONSTRAINT ai_employee_runs_session_fk FOREIGN KEY (workspace_id, session_id)
    REFERENCES ai_agent_sessions(workspace_id, id) ON DELETE SET NULL (session_id);
--> statement-breakpoint
CREATE POLICY ai_employee_chat_owner ON ai_agent_sessions AS RESTRICTIVE FOR ALL TO app_user
  USING (employee_id IS NULL OR member_id = app_member_id());--> statement-breakpoint
CREATE POLICY ai_employee_chat_owner ON ai_agent_messages AS RESTRICTIVE FOR ALL TO app_user
  USING (EXISTS (
    SELECT 1 FROM ai_agent_sessions s
    WHERE s.workspace_id = ai_agent_messages.workspace_id AND s.id = ai_agent_messages.session_id
  ));
