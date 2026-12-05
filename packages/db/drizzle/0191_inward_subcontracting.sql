-- Давальческое сырьё: полный цикл (задача 1386) — заказ давальца, партии и серийные номера, резерв,
-- списание в производство, возврат неиспользованного сырья и брака, журнал движений.
-- Количества по-прежнему лежат в customer_stock_balances (только давалец, без заказа), а этот журнал
-- хранит детализацию: заказ, строку, партию, серийный номер и вид движения (физическое или резерв).
CREATE TABLE "inward_subcontract_orders" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "number" text NOT NULL,
    "date" date NOT NULL,
    "company_id" uuid NOT NULL,
    "contract_id" uuid,
    "warehouse_id" uuid NOT NULL,
    "status" text DEFAULT 'draft' NOT NULL,
    "planned_from" date,
    "planned_to" date,
    "comment" text DEFAULT '' NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    "archived_at" timestamp with time zone,
    CONSTRAINT "inward_subcontract_orders_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "inward_orders_status_chk" CHECK ("inward_subcontract_orders"."status" in ('draft','confirmed','in_progress','completed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "inward_subcontract_lines" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "order_id" uuid NOT NULL,
    "kind" text NOT NULL,
    "product_id" uuid NOT NULL,
    "qty" numeric(18, 3) NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "comment" text DEFAULT '' NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "inward_subcontract_lines_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "inward_lines_kind_chk" CHECK ("inward_subcontract_lines"."kind" in ('material','product')),
    CONSTRAINT "inward_lines_qty_chk" CHECK ("inward_subcontract_lines"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "inward_stock_batches" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "order_id" uuid NOT NULL,
    "line_id" uuid,
    "warehouse_id" uuid NOT NULL,
    "product_id" uuid NOT NULL,
    "owner_company_id" uuid NOT NULL,
    "number" text NOT NULL,
    "produced_at" date,
    "expires_at" date,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "inward_stock_batches_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "inward_batches_number_chk" CHECK ("inward_stock_batches"."number" <> '')
);
--> statement-breakpoint
CREATE TABLE "inward_stock_serials" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "order_id" uuid NOT NULL,
    "line_id" uuid,
    "batch_id" uuid,
    "warehouse_id" uuid NOT NULL,
    "product_id" uuid NOT NULL,
    "owner_company_id" uuid NOT NULL,
    "serial" text NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "inward_stock_serials_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "inward_serials_serial_chk" CHECK ("inward_stock_serials"."serial" <> '')
);
--> statement-breakpoint
CREATE TABLE "inward_stock_moves" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "seq" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    "order_id" uuid NOT NULL,
    "line_id" uuid,
    "warehouse_id" uuid NOT NULL,
    "product_id" uuid NOT NULL,
    "owner_company_id" uuid NOT NULL,
    "batch_id" uuid,
    "serial_id" uuid,
    "move_kind" text NOT NULL,
    "qty" numeric(18, 3) NOT NULL,
    "reason" text DEFAULT '' NOT NULL,
    "moved_at" date NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "inward_stock_moves_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "inward_moves_kind_chk" CHECK ("inward_stock_moves"."move_kind" in ('receipt','reserve','release_reserve','consume','return_unused','return_defect')),
    CONSTRAINT "inward_moves_qty_chk" CHECK ("inward_stock_moves"."qty" <> 0)
);
--> statement-breakpoint
ALTER TABLE "inward_subcontract_orders" ADD CONSTRAINT "inward_orders_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_orders" ADD CONSTRAINT "inward_orders_company_fk" FOREIGN KEY ("workspace_id","company_id") REFERENCES "public"."companies"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_orders" ADD CONSTRAINT "inward_orders_contract_fk" FOREIGN KEY ("workspace_id","contract_id") REFERENCES "public"."contracts"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_orders" ADD CONSTRAINT "inward_orders_warehouse_fk" FOREIGN KEY ("workspace_id","warehouse_id") REFERENCES "public"."warehouses"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_lines" ADD CONSTRAINT "inward_lines_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_lines" ADD CONSTRAINT "inward_lines_order_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."inward_subcontract_orders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_subcontract_lines" ADD CONSTRAINT "inward_lines_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_stock_batches_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_batches_order_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."inward_subcontract_orders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_batches_line_fk" FOREIGN KEY ("workspace_id","line_id") REFERENCES "public"."inward_subcontract_lines"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_batches_warehouse_fk" FOREIGN KEY ("workspace_id","warehouse_id") REFERENCES "public"."warehouses"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_batches_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_batches" ADD CONSTRAINT "inward_batches_owner_fk" FOREIGN KEY ("workspace_id","owner_company_id") REFERENCES "public"."companies"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_stock_serials_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_order_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."inward_subcontract_orders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_line_fk" FOREIGN KEY ("workspace_id","line_id") REFERENCES "public"."inward_subcontract_lines"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_batch_fk" FOREIGN KEY ("workspace_id","batch_id") REFERENCES "public"."inward_stock_batches"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_warehouse_fk" FOREIGN KEY ("workspace_id","warehouse_id") REFERENCES "public"."warehouses"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_serials" ADD CONSTRAINT "inward_serials_owner_fk" FOREIGN KEY ("workspace_id","owner_company_id") REFERENCES "public"."companies"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_stock_moves_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_order_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."inward_subcontract_orders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_line_fk" FOREIGN KEY ("workspace_id","line_id") REFERENCES "public"."inward_subcontract_lines"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_warehouse_fk" FOREIGN KEY ("workspace_id","warehouse_id") REFERENCES "public"."warehouses"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_owner_fk" FOREIGN KEY ("workspace_id","owner_company_id") REFERENCES "public"."companies"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_batch_fk" FOREIGN KEY ("workspace_id","batch_id") REFERENCES "public"."inward_stock_batches"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_stock_moves" ADD CONSTRAINT "inward_moves_serial_fk" FOREIGN KEY ("workspace_id","serial_id") REFERENCES "public"."inward_stock_serials"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inward_subcontract_orders_number_uq" ON "inward_subcontract_orders" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX "inward_orders_company_idx" ON "inward_subcontract_orders" USING btree ("workspace_id","company_id");--> statement-breakpoint
CREATE INDEX "inward_orders_status_idx" ON "inward_subcontract_orders" USING btree ("workspace_id","status","date");--> statement-breakpoint
CREATE INDEX "inward_lines_order_idx" ON "inward_subcontract_lines" USING btree ("workspace_id","order_id");--> statement-breakpoint
CREATE INDEX "inward_lines_product_idx" ON "inward_subcontract_lines" USING btree ("workspace_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inward_batches_key_uq" ON "inward_stock_batches" USING btree ("workspace_id","order_id","product_id","number");--> statement-breakpoint
CREATE INDEX "inward_batches_fefo_idx" ON "inward_stock_batches" USING btree ("workspace_id","order_id","product_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inward_serials_serial_uq" ON "inward_stock_serials" USING btree ("workspace_id","product_id",lower("serial"));--> statement-breakpoint
CREATE INDEX "inward_serials_order_idx" ON "inward_stock_serials" USING btree ("workspace_id","order_id","product_id");--> statement-breakpoint
CREATE INDEX "inward_moves_order_idx" ON "inward_stock_moves" USING btree ("workspace_id","order_id","seq");--> statement-breakpoint
CREATE INDEX "inward_moves_line_idx" ON "inward_stock_moves" USING btree ("workspace_id","line_id","seq");--> statement-breakpoint
CREATE INDEX "inward_moves_batch_idx" ON "inward_stock_moves" USING btree ("workspace_id","batch_id");--> statement-breakpoint
CREATE INDEX "inward_moves_serial_idx" ON "inward_stock_moves" USING btree ("workspace_id","serial_id");--> statement-breakpoint
CREATE INDEX "inward_moves_kind_idx" ON "inward_stock_moves" USING btree ("workspace_id","move_kind","moved_at");--> statement-breakpoint
SELECT app_secure_tenant_table('public.inward_subcontract_orders'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.inward_subcontract_lines'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.inward_stock_batches'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.inward_stock_serials'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.inward_stock_moves'::regclass);
