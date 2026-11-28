-- Бригады (свои и внешние подрядчики), списание материалов и работа техники по норме в смене объекта.
CREATE TABLE "brigades" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"is_external" boolean DEFAULT false NOT NULL,
	"counterparty_id" uuid,
	"lead_member_id" uuid,
	"lead_name" text DEFAULT '' NOT NULL,
	"inspector_member_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brigades_ws_id_uq" UNIQUE("workspace_id","id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "brigades_ws_name_uq" ON "brigades" USING btree ("workspace_id", lower("name")) WHERE "archived_at" is null;--> statement-breakpoint
ALTER TABLE "brigades" ADD CONSTRAINT "brigades_counterparty_fk" FOREIGN KEY ("workspace_id","counterparty_id") REFERENCES "public"."companies"("workspace_id","id") ON DELETE SET NULL ("counterparty_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brigades" ADD CONSTRAINT "brigades_lead_fk" FOREIGN KEY ("workspace_id","lead_member_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE SET NULL ("lead_member_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brigades" ADD CONSTRAINT "brigades_inspector_fk" FOREIGN KEY ("workspace_id","inspector_member_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE SET NULL ("inspector_member_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "brigades_ws_external_idx" ON "brigades" USING btree ("workspace_id","is_external");--> statement-breakpoint
SELECT app_secure_tenant_table('public.brigades'::regclass);--> statement-breakpoint

CREATE TABLE "brigade_members" (
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"brigade_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brigade_members_ws_id_uq" UNIQUE("workspace_id","brigade_id","member_id")
);--> statement-breakpoint
ALTER TABLE "brigade_members" ADD CONSTRAINT "brigade_members_brigade_fk" FOREIGN KEY ("workspace_id","brigade_id") REFERENCES "public"."brigades"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brigade_members" ADD CONSTRAINT "brigade_members_member_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "brigade_members_brigade_idx" ON "brigade_members" USING btree ("brigade_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.brigade_members'::regclass);--> statement-breakpoint

ALTER TABLE "fleet_vehicles" ADD COLUMN "hourly_rate" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "fleet_vehicles" ADD CONSTRAINT "fleet_vehicles_hourly_rate_chk" CHECK ("hourly_rate" is null or "hourly_rate" >= 0);--> statement-breakpoint

ALTER TABLE "object_estimate_items" ADD COLUMN "equipment_hours_norm" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "object_estimate_items" DROP CONSTRAINT "object_estimate_items_amounts_chk";--> statement-breakpoint
ALTER TABLE "object_estimate_items" ADD CONSTRAINT "object_estimate_items_amounts_chk" CHECK ("qty" >= 0 and "price" >= 0 and "cost_price" >= 0 and "labor_hours" >= 0 and "equipment_hours_norm" >= 0);--> statement-breakpoint

ALTER TABLE "object_shifts" ADD COLUMN "brigade_id" uuid;--> statement-breakpoint
ALTER TABLE "object_shifts" ADD COLUMN "inspector_id" uuid;--> statement-breakpoint
ALTER TABLE "object_shifts" ADD COLUMN "write_off_document_id" uuid;--> statement-breakpoint
ALTER TABLE "object_shifts" DROP CONSTRAINT "object_shifts_object_date_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "object_shifts_no_brigade_uq" ON "object_shifts" USING btree ("object_id","work_date","foreman_id") WHERE "brigade_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "object_shifts_brigade_uq" ON "object_shifts" USING btree ("object_id","work_date","brigade_id") WHERE "brigade_id" is not null;--> statement-breakpoint
ALTER TABLE "object_shifts" ADD CONSTRAINT "object_shifts_brigade_fk" FOREIGN KEY ("workspace_id","brigade_id") REFERENCES "public"."brigades"("workspace_id","id") ON DELETE SET NULL ("brigade_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_shifts" ADD CONSTRAINT "object_shifts_inspector_fk" FOREIGN KEY ("workspace_id","inspector_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE SET NULL ("inspector_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_shifts" ADD CONSTRAINT "object_shifts_write_off_fk" FOREIGN KEY ("workspace_id","write_off_document_id") REFERENCES "public"."documents"("workspace_id","id") ON DELETE SET NULL ("write_off_document_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "object_shifts_brigade_idx" ON "object_shifts" USING btree ("workspace_id","brigade_id");--> statement-breakpoint

CREATE TABLE "object_shift_materials" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"shift_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(18, 3) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "object_shift_materials_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "object_shift_materials_shift_product_uq" UNIQUE("shift_id","product_id"),
	CONSTRAINT "object_shift_materials_qty_chk" CHECK ("qty" > 0)
);--> statement-breakpoint
ALTER TABLE "object_shift_materials" ADD CONSTRAINT "object_shift_materials_shift_fk" FOREIGN KEY ("workspace_id","shift_id") REFERENCES "public"."object_shifts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_shift_materials" ADD CONSTRAINT "object_shift_materials_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "object_shift_materials_shift_idx" ON "object_shift_materials" USING btree ("workspace_id","shift_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.object_shift_materials'::regclass);--> statement-breakpoint

CREATE TABLE "object_shift_equipment" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"shift_id" uuid NOT NULL,
	"vehicle_id" uuid,
	"equipment_name" text DEFAULT '' NOT NULL,
	"estimate_item_id" uuid,
	"volume_qty" numeric(18, 3),
	"hours_norm" numeric(18, 4),
	"hours" numeric(8, 2) NOT NULL,
	"hourly_rate" numeric(18, 2),
	"cost_amount" numeric(18, 2),
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "object_shift_equipment_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "object_shift_equipment_hours_chk" CHECK ("hours" > 0 and "hours" <= 240),
	CONSTRAINT "object_shift_equipment_nums_chk" CHECK (("volume_qty" is null or "volume_qty" >= 0) and ("hours_norm" is null or "hours_norm" >= 0) and ("hourly_rate" is null or "hourly_rate" >= 0) and ("cost_amount" is null or "cost_amount" >= 0))
);--> statement-breakpoint
ALTER TABLE "object_shift_equipment" ADD CONSTRAINT "object_shift_equipment_shift_fk" FOREIGN KEY ("workspace_id","shift_id") REFERENCES "public"."object_shifts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_shift_equipment" ADD CONSTRAINT "object_shift_equipment_vehicle_fk" FOREIGN KEY ("workspace_id","vehicle_id") REFERENCES "public"."fleet_vehicles"("workspace_id","id") ON DELETE SET NULL ("vehicle_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_shift_equipment" ADD CONSTRAINT "object_shift_equipment_item_fk" FOREIGN KEY ("workspace_id","estimate_item_id") REFERENCES "public"."object_estimate_items"("workspace_id","id") ON DELETE SET NULL ("estimate_item_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "object_shift_equipment_shift_idx" ON "object_shift_equipment" USING btree ("workspace_id","shift_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.object_shift_equipment'::regclass);
