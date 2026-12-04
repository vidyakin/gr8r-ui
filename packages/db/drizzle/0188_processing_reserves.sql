-- Резерв сырья под заказ переработчику (задача 1387): партии и серийные номера резерва.
-- Сам резерв остаётся в stock_reservations (owner — строка заказа поставщику), а детализация лежит в этих таблицах.
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_ws_id_uq" UNIQUE("workspace_id","id");--> statement-breakpoint
CREATE TABLE "stock_reservation_batches" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "reservation_id" uuid NOT NULL,
    "batch_id" uuid NOT NULL,
    "qty" numeric(18, 3) NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "stock_reservation_batches_ws_id_uq" UNIQUE("workspace_id","id"),
    CONSTRAINT "stock_reservation_batches_qty_chk" CHECK ("stock_reservation_batches"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservation_serials" (
    "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "reservation_id" uuid NOT NULL,
    "serial_id" uuid NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "stock_reservation_serials_ws_id_uq" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "stock_reservation_batches" ADD CONSTRAINT "stock_reservation_batches_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_batches" ADD CONSTRAINT "stock_reservation_batches_reservation_fk" FOREIGN KEY ("workspace_id","reservation_id") REFERENCES "public"."stock_reservations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_batches" ADD CONSTRAINT "stock_reservation_batches_batch_fk" FOREIGN KEY ("workspace_id","batch_id") REFERENCES "public"."stock_batches"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_serials" ADD CONSTRAINT "stock_reservation_serials_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_serials" ADD CONSTRAINT "stock_reservation_serials_reservation_fk" FOREIGN KEY ("workspace_id","reservation_id") REFERENCES "public"."stock_reservations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_serials" ADD CONSTRAINT "stock_reservation_serials_serial_fk" FOREIGN KEY ("workspace_id","serial_id") REFERENCES "public"."serial_numbers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_reservation_batches_uq" ON "stock_reservation_batches" USING btree ("workspace_id","reservation_id","batch_id");--> statement-breakpoint
CREATE INDEX "stock_reservation_batches_batch_idx" ON "stock_reservation_batches" USING btree ("workspace_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_reservation_serials_uq" ON "stock_reservation_serials" USING btree ("workspace_id","reservation_id","serial_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_reservation_serials_serial_uq" ON "stock_reservation_serials" USING btree ("workspace_id","serial_id");--> statement-breakpoint
CREATE INDEX "stock_reservation_serials_reservation_idx" ON "stock_reservation_serials" USING btree ("reservation_id");--> statement-breakpoint
SELECT app_secure_tenant_table('public.stock_reservation_batches'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.stock_reservation_serials'::regclass);
