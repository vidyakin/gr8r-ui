CREATE TABLE "telephony_connections" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "provider" text NOT NULL,
  "name" text NOT NULL DEFAULT '',
  "enabled" boolean NOT NULL DEFAULT true,
  "webhook_token" text NOT NULL,
  "api_url" text,
  "api_key_secret" text,
  "api_salt_secret" text,
  "auto_create_lead" boolean NOT NULL DEFAULT true,
  "auto_task_on_missed" boolean NOT NULL DEFAULT true,
  "smart_routing" boolean NOT NULL DEFAULT true,
  "download_recordings" boolean NOT NULL DEFAULT true,
  "auto_transcribe" boolean NOT NULL DEFAULT false,
  "auto_summarize" boolean NOT NULL DEFAULT false,
  "stt_base_url" text,
  "stt_model" text,
  "stt_language" text,
  "stt_api_key_secret" text,
  "last_event_at" timestamptz,
  "last_error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "telephony_connections_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "telephony_connections_webhook_token_uq" UNIQUE ("webhook_token"),
  CONSTRAINT "telephony_connections_provider_chk" CHECK ("provider" IN ('mango', 'megafon', 'generic'))
);--> statement-breakpoint
CREATE INDEX "telephony_connections_ws_idx" ON "telephony_connections" ("workspace_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.telephony_connections'::regclass);--> statement-breakpoint

CREATE TABLE "telephony_extensions" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "connection_id" uuid NOT NULL,
  "member_id" uuid NOT NULL,
  "extension" text NOT NULL,
  "sip_login" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "telephony_extensions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "telephony_extensions_conn_ext_uq" UNIQUE ("workspace_id", "connection_id", "extension"),
  CONSTRAINT "telephony_extensions_conn_fk" FOREIGN KEY ("workspace_id", "connection_id") REFERENCES "telephony_connections" ("workspace_id", "id") ON DELETE cascade,
  CONSTRAINT "telephony_extensions_member_fk" FOREIGN KEY ("workspace_id", "member_id") REFERENCES "members" ("workspace_id", "id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX "telephony_extensions_member_idx" ON "telephony_extensions" ("workspace_id", "member_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.telephony_extensions'::regclass);--> statement-breakpoint

CREATE TABLE "crm_calls" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "connection_id" uuid,
  "provider" text NOT NULL,
  "external_id" text NOT NULL,
  "direction" text NOT NULL,
  "status" text NOT NULL,
  "from_number" text NOT NULL DEFAULT '',
  "to_number" text NOT NULL DEFAULT '',
  "phone_norm" text NOT NULL DEFAULT '',
  "extension" text,
  "member_id" uuid,
  "lead_id" uuid,
  "contact_id" uuid,
  "company_id" uuid,
  "deal_id" uuid,
  "activity_id" uuid,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "answered_at" timestamptz,
  "ended_at" timestamptz,
  "duration_sec" integer NOT NULL DEFAULT 0,
  "talk_sec" integer NOT NULL DEFAULT 0,
  "recording_external_id" text,
  "recording_url" text,
  "recording_s3_key" text,
  "recording_mime" text,
  "recording_size" integer,
  "recording_status" text NOT NULL DEFAULT 'none',
  "transcript" text,
  "transcript_status" text NOT NULL DEFAULT 'none',
  "ai_summary" text,
  "ai_summary_status" text NOT NULL DEFAULT 'none',
  "raw_payload" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "crm_calls_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "crm_calls_ws_ext_uq" UNIQUE ("workspace_id", "provider", "external_id"),
  CONSTRAINT "crm_calls_direction_chk" CHECK ("direction" IN ('in', 'out')),
  CONSTRAINT "crm_calls_status_chk" CHECK ("status" IN ('ringing', 'answered', 'missed', 'failed', 'busy')),
  CONSTRAINT "crm_calls_rec_status_chk" CHECK ("recording_status" IN ('none', 'pending', 'ready', 'failed')),
  CONSTRAINT "crm_calls_tr_status_chk" CHECK ("transcript_status" IN ('none', 'pending', 'ready', 'failed')),
  CONSTRAINT "crm_calls_sum_status_chk" CHECK ("ai_summary_status" IN ('none', 'pending', 'ready', 'failed')),
  CONSTRAINT "crm_calls_dur_chk" CHECK ("duration_sec" >= 0 AND "talk_sec" >= 0),
  CONSTRAINT "crm_calls_conn_fk" FOREIGN KEY ("workspace_id", "connection_id") REFERENCES "telephony_connections" ("workspace_id", "id") ON DELETE SET NULL ("connection_id"),
  CONSTRAINT "crm_calls_member_fk" FOREIGN KEY ("workspace_id", "member_id") REFERENCES "members" ("workspace_id", "id") ON DELETE SET NULL ("member_id"),
  CONSTRAINT "crm_calls_lead_fk" FOREIGN KEY ("workspace_id", "lead_id") REFERENCES "leads" ("workspace_id", "id") ON DELETE SET NULL ("lead_id"),
  CONSTRAINT "crm_calls_contact_fk" FOREIGN KEY ("workspace_id", "contact_id") REFERENCES "contacts" ("workspace_id", "id") ON DELETE SET NULL ("contact_id"),
  CONSTRAINT "crm_calls_company_fk" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies" ("workspace_id", "id") ON DELETE SET NULL ("company_id"),
  CONSTRAINT "crm_calls_deal_fk" FOREIGN KEY ("workspace_id", "deal_id") REFERENCES "deals" ("workspace_id", "id") ON DELETE SET NULL ("deal_id")
);--> statement-breakpoint
CREATE INDEX "crm_calls_ws_started_idx" ON "crm_calls" ("workspace_id", "started_at" DESC);--> statement-breakpoint
CREATE INDEX "crm_calls_ws_phone_idx" ON "crm_calls" ("workspace_id", "phone_norm");--> statement-breakpoint
CREATE INDEX "crm_calls_ws_activity_idx" ON "crm_calls" ("workspace_id", "activity_id");--> statement-breakpoint
CREATE INDEX "crm_calls_ws_member_idx" ON "crm_calls" ("workspace_id", "member_id", "started_at" DESC);--> statement-breakpoint
SELECT app_secure_tenant_table('public.crm_calls'::regclass);
