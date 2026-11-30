CREATE TABLE ai_adapters (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('openai', 'openrouter', 'vllm', 'ollama', 'custom')),
  base_url text NOT NULL,
  secret_name text,
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_adapters'::regclass);--> statement-breakpoint

CREATE TABLE ai_model_profiles (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  adapter_id uuid NOT NULL,
  name text NOT NULL,
  model_id text NOT NULL,
  input_price_per_1m numeric(18,6) NOT NULL CHECK (input_price_per_1m >= 0),
  output_price_per_1m numeric(18,6) NOT NULL CHECK (output_price_per_1m >= 0),
  max_tokens integer NOT NULL CHECK (max_tokens BETWEEN 1 AND 65536),
  temperature numeric(4,3) NOT NULL CHECK (temperature BETWEEN 0 AND 2),
  monthly_budget_limit numeric(18,6) CHECK (monthly_budget_limit >= 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, adapter_id) REFERENCES ai_adapters(workspace_id, id)
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_model_profiles'::regclass);--> statement-breakpoint

CREATE TABLE ai_employee_runs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  employee_id uuid,
  version_id uuid,
  session_id uuid,
  model_profile_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  prompt_tokens integer NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens integer NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  cost_usd numeric(25,12) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, model_profile_id) REFERENCES ai_model_profiles(workspace_id, id)
);--> statement-breakpoint
CREATE INDEX ai_employee_runs_profile_month_idx ON ai_employee_runs(workspace_id, model_profile_id, created_at);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_employee_runs'::regclass);
