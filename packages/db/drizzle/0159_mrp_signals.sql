-- Сигналы MRP (Action / Exception Messages): expedite, de_expedite, cancel, shortage, late_order.
CREATE TABLE "mrp_signals" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"product_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"document_id" uuid,
	"suggested_date" date,
	"qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mrp_signals_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "mrp_signals_kind_chk" CHECK ("kind" in ('expedite','de_expedite','cancel','shortage','late_order')),
	CONSTRAINT "mrp_signals_severity_chk" CHECK ("severity" in ('info','warn','critical')),
	CONSTRAINT "mrp_signals_status_chk" CHECK ("status" in ('open','applied','dismissed')),
	CONSTRAINT "mrp_signals_qty_chk" CHECK ("qty" >= 0)
);--> statement-breakpoint
ALTER TABLE "mrp_signals" ADD CONSTRAINT "mrp_signals_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_signals" ADD CONSTRAINT "mrp_signals_warehouse_fk" FOREIGN KEY ("workspace_id","warehouse_id") REFERENCES "public"."warehouses"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_signals" ADD CONSTRAINT "mrp_signals_document_fk" FOREIGN KEY ("workspace_id","document_id") REFERENCES "public"."documents"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mrp_signals_ws_status_idx" ON "mrp_signals" USING btree ("workspace_id","status","severity","created_at");--> statement-breakpoint
CREATE INDEX "mrp_signals_ws_run_idx" ON "mrp_signals" USING btree ("workspace_id","run_id");--> statement-breakpoint
CREATE INDEX "mrp_signals_ws_product_idx" ON "mrp_signals" USING btree ("workspace_id","product_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.mrp_signals'::regclass);
