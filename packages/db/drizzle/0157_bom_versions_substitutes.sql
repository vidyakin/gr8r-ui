-- Версии спецификаций по датам (valid_from / valid_to) и аналоги/замены материалов (product_substitutes).
ALTER TABLE "manufactured_items" ADD COLUMN "valid_from" date;--> statement-breakpoint
ALTER TABLE "manufactured_items" ADD COLUMN "valid_to" date;--> statement-breakpoint
ALTER TABLE "manufactured_items" ADD CONSTRAINT "manufactured_items_valid_dates_chk" CHECK ("valid_to" is null or "valid_from" is null or "valid_to" >= "valid_from");--> statement-breakpoint
CREATE TABLE "product_substitutes" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"product_id" uuid NOT NULL,
	"substitute_product_id" uuid NOT NULL,
	"ratio" numeric(18, 6) DEFAULT '1' NOT NULL,
	"priority" integer DEFAULT 1 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_substitutes_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "product_substitutes_diff_chk" CHECK ("product_id" <> "substitute_product_id"),
	CONSTRAINT "product_substitutes_ratio_chk" CHECK ("ratio" > 0),
	CONSTRAINT "product_substitutes_priority_chk" CHECK ("priority" >= 1)
);--> statement-breakpoint
ALTER TABLE "product_substitutes" ADD CONSTRAINT "product_substitutes_product_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_substitutes" ADD CONSTRAINT "product_substitutes_substitute_fk" FOREIGN KEY ("workspace_id","substitute_product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_substitutes_ws_pair_uq" ON "product_substitutes" USING btree ("workspace_id","product_id","substitute_product_id");--> statement-breakpoint
CREATE INDEX "product_substitutes_ws_product_idx" ON "product_substitutes" USING btree ("workspace_id","product_id","priority");--> statement-breakpoint
SELECT app_secure_tenant_table('public.product_substitutes'::regclass);
