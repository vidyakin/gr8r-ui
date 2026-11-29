CREATE TABLE "ai_agent_sessions" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "member_id" uuid NOT NULL,
  "title" text NOT NULL DEFAULT '',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_agent_sessions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "ai_agent_sessions_member_fk" FOREIGN KEY ("workspace_id", "member_id") REFERENCES "members" ("workspace_id", "id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX "ai_agent_sessions_member_idx" ON "ai_agent_sessions" ("workspace_id", "member_id", "updated_at" DESC);--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_agent_sessions'::regclass);--> statement-breakpoint

CREATE TABLE "ai_agent_messages" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "session_id" uuid NOT NULL,
  "seq" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  "role" text NOT NULL,
  "content" text NOT NULL,
  "plan" jsonb,
  "confirmed_at" timestamptz,
  "discarded_at" timestamptz,
  "error_code" text,
  "prompt_tokens" integer NOT NULL DEFAULT 0,
  "completion_tokens" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_agent_messages_session_fk" FOREIGN KEY ("workspace_id", "session_id") REFERENCES "ai_agent_sessions" ("workspace_id", "id") ON DELETE cascade,
  CONSTRAINT "ai_agent_messages_role_chk" CHECK ("role" IN ('user', 'assistant')),
  CONSTRAINT "ai_agent_messages_usage_chk" CHECK ("prompt_tokens" >= 0 AND "completion_tokens" >= 0)
);--> statement-breakpoint
CREATE INDEX "ai_agent_messages_session_idx" ON "ai_agent_messages" ("workspace_id", "session_id", "seq");--> statement-breakpoint
CREATE INDEX "ai_agent_messages_usage_idx" ON "ai_agent_messages" ("workspace_id", "created_at") WHERE "role" = 'assistant';--> statement-breakpoint
SELECT app_secure_tenant_table('public.ai_agent_messages'::regclass);
