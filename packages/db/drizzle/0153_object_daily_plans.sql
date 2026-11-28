-- Дневное планирование работ, материалов и техники по объекту на основании сметы.
CREATE TABLE "object_daily_plans" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"object_id" uuid NOT NULL,
	"plan_date" date NOT NULL,
	"brigade_id" uuid,
	"kind" text NOT NULL,
	"estimate_item_id" uuid,
	"product_id" uuid,
	"vehicle_id" uuid,
	"equipment_name" text DEFAULT '' NOT NULL,
	"planned_qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"planned_hours" numeric(8, 2) DEFAULT '0' NOT NULL,
	"hours_norm" numeric(18, 4),
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "object_daily_plans_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "object_daily_plans_kind_chk" CHECK ("kind" in ('volume','material','equipment')),
	CONSTRAINT "object_daily_plans_nums_chk" CHECK ("planned_qty" >= 0 and "planned_hours" >= 0 and ("hours_norm" is null or "hours_norm" >= 0))
);--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_object_fk" FOREIGN KEY ("workspace_id","object_id") REFERENCES "public"."objects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_brigade_fk" FOREIGN KEY ("workspace_id","brigade_id") REFERENCES "public"."brigades"("workspace_id","id") ON DELETE SET NULL ("brigade_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_item_fk" FOREIGN KEY ("workspace_id","estimate_item_id") REFERENCES "public"."object_estimate_items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_vehicle_fk" FOREIGN KEY ("workspace_id","vehicle_id") REFERENCES "public"."fleet_vehicles"("workspace_id","id") ON DELETE SET NULL ("vehicle_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "object_daily_plans_obj_date_idx" ON "object_daily_plans" USING btree ("workspace_id","object_id","plan_date");--> statement-breakpoint
CREATE INDEX "object_daily_plans_brigade_date_idx" ON "object_daily_plans" USING btree ("workspace_id","brigade_id","plan_date");--> statement-breakpoint
SELECT app_secure_tenant_table('public.object_daily_plans'::regclass);
