-- Обратное планирование, время переналадки (setup_hours), перекрытие операций (overlap_pct) и альтернативные участки (APS).
ALTER TABLE "operations" ADD COLUMN "setup_hours" numeric(8, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_setup_chk" CHECK ("setup_hours" >= 0);--> statement-breakpoint
ALTER TABLE "bom_lines" ADD COLUMN "overlap_pct" numeric(5, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_overlap_chk" CHECK ("overlap_pct" >= 0 and "overlap_pct" <= 100);--> statement-breakpoint
CREATE TABLE "operation_alt_work_centers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"work_center_id" uuid NOT NULL,
	"priority" integer DEFAULT 1 NOT NULL,
	"efficiency" numeric(6, 3) DEFAULT '1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_alt_work_centers_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "operation_alt_work_centers_op_wc_uq" UNIQUE("workspace_id","operation_id","work_center_id"),
	CONSTRAINT "operation_alt_wc_efficiency_chk" CHECK ("efficiency" > 0),
	CONSTRAINT "operation_alt_wc_priority_chk" CHECK ("priority" >= 1)
);--> statement-breakpoint
ALTER TABLE "operation_alt_work_centers" ADD CONSTRAINT "operation_alt_work_centers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_alt_work_centers" ADD CONSTRAINT "operation_alt_wc_operation_fk" FOREIGN KEY ("workspace_id","operation_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_alt_work_centers" ADD CONSTRAINT "operation_alt_wc_work_center_fk" FOREIGN KEY ("workspace_id","work_center_id") REFERENCES "public"."work_centers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_alt_wc_op_idx" ON "operation_alt_work_centers" USING btree ("workspace_id","operation_id","priority");--> statement-breakpoint
SELECT app_secure_tenant_table('public.operation_alt_work_centers'::regclass);
