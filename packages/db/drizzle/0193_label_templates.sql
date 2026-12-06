CREATE TABLE "label_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"kind" text NOT NULL CHECK ("kind" in ('marking', 'product')),
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "label_templates_ws_kind_idx" ON "label_templates" USING btree ("workspace_id","kind");--> statement-breakpoint
SELECT app_secure_tenant_table('public.label_templates'::regclass);
