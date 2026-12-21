-- Справочник тендерных площадок (ЭТП) и ссылка tenders.platform_id.
CREATE TABLE IF NOT EXISTS "tender_platforms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "name" text NOT NULL,
  "url" text DEFAULT '' NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "tender_platforms_ws_id_uq" UNIQUE ("workspace_id", "id")
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tender_platforms_ws_name_uq" ON "tender_platforms" ("workspace_id", lower("name"));--> statement-breakpoint

ALTER TABLE "tenders" ADD COLUMN IF NOT EXISTS "platform_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "tenders" ADD CONSTRAINT "tenders_platform_fk"
    FOREIGN KEY ("workspace_id", "platform_id") REFERENCES "public"."tender_platforms"("workspace_id", "id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

SELECT app_secure_tenant_table('public.tender_platforms'::regclass);
