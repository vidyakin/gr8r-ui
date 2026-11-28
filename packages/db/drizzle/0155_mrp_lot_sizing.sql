-- Политики партионности в нормах запаса: MOQ, кратность партии и буфер на приёмку/ОТК.
ALTER TABLE "stock_levels" ADD COLUMN "min_order_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "stock_levels" ADD COLUMN "order_multiple" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "stock_levels" ADD COLUMN "safety_lead_days" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_lot_sizing_chk" CHECK (("min_order_qty" IS NULL OR "min_order_qty" >= 0) AND ("order_multiple" IS NULL OR "order_multiple" >= 0) AND "safety_lead_days" >= 0);
