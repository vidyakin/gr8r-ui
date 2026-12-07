-- Intercompany: передачи товаров и взаиморасчёты между своими организациями, регистр владения по организациям и флаг ВГО.
ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "target_organization_id" uuid,
  ADD COLUMN IF NOT EXISTS "is_intercompany" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_target_org_fk') THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_target_org_fk"
      FOREIGN KEY ("workspace_id", "target_organization_id")
      REFERENCES "organizations"("workspace_id", "id");
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_type_chk";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_type_chk" CHECK (
  "type" IN (
    'quote','customer_order','invoice','realization','act','customer_return',
    'supplier_order','receipt','supplier_return',
    'stock_transfer','write_off','stock_posting','opening_stock','inventory_count',
    'production_order','production','work_order','piecework_order','other_costs','material_allocation',
    'tolling_receipt','tolling_report','tolling_return','sales_plan','service_day',
    'cash_receipt','cash_payment','bank_receipt','bank_payment','advance_report','payment_request','opening_balance',
    'payroll','payroll_statement','price_setting','landed_cost','cost_allocation','intercompany_transfer'
  )
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_operation_chk";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_operation_chk" CHECK (
  "operation" IS NULL OR "operation" IN (
    'transfer','in_transit','to_operation','from_operation','assembly','disassembly','processing',
    'from_customer','supplier_refund','from_accountable','other_income',
    'to_supplier','customer_refund','to_accountable','other_expense','money_transfer','salary_payment','intercompany_payment'
  )
);
--> statement-breakpoint
ALTER TABLE "cash_moves" ADD COLUMN IF NOT EXISTS "is_intercompany" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "intercompany_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "seller_organization_id" uuid NOT NULL,
  "buyer_organization_id" uuid NOT NULL,
  "price_mode" text NOT NULL DEFAULT 'cost_markup',
  "markup_pct" numeric(7,2) NOT NULL DEFAULT 5.00,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "intercompany_rules_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "intercompany_rules_pair_uq" UNIQUE ("workspace_id", "seller_organization_id", "buyer_organization_id"),
  CONSTRAINT "intercompany_rules_seller_fk" FOREIGN KEY ("workspace_id", "seller_organization_id") REFERENCES "organizations"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "intercompany_rules_buyer_fk" FOREIGN KEY ("workspace_id", "buyer_organization_id") REFERENCES "organizations"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "intercompany_rules_diff_chk" CHECK ("seller_organization_id" <> "buyer_organization_id"),
  CONSTRAINT "intercompany_rules_price_mode_chk" CHECK ("price_mode" IN ('cost','cost_markup','manual')),
  CONSTRAINT "intercompany_rules_markup_chk" CHECK ("markup_pct" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "org_stock_moves" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "organization_id" uuid NOT NULL,
  "warehouse_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "document_line_id" uuid,
  "qty" numeric(18,3) NOT NULL,
  "cost" numeric(18,4) NOT NULL DEFAULT 0,
  "moved_at" date NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "org_stock_moves_org_fk" FOREIGN KEY ("workspace_id", "organization_id") REFERENCES "organizations"("workspace_id", "id"),
  CONSTRAINT "org_stock_moves_wh_fk" FOREIGN KEY ("workspace_id", "warehouse_id") REFERENCES "warehouses"("workspace_id", "id"),
  CONSTRAINT "org_stock_moves_prod_fk" FOREIGN KEY ("workspace_id", "product_id") REFERENCES "products"("workspace_id", "id"),
  CONSTRAINT "org_stock_moves_doc_fk" FOREIGN KEY ("workspace_id", "document_id") REFERENCES "documents"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "org_stock_moves_qty_chk" CHECK ("qty" <> 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_stock_moves_doc_idx" ON "org_stock_moves" ("document_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_stock_moves_key_idx" ON "org_stock_moves" ("workspace_id", "organization_id", "warehouse_id", "product_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "org_stock_balances" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "organization_id" uuid NOT NULL,
  "warehouse_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "qty" numeric(18,3) NOT NULL DEFAULT 0,
  "avg_cost" numeric(18,4) NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("workspace_id", "organization_id", "warehouse_id", "product_id"),
  CONSTRAINT "org_stock_balances_org_fk" FOREIGN KEY ("workspace_id", "organization_id") REFERENCES "organizations"("workspace_id", "id"),
  CONSTRAINT "org_stock_balances_wh_fk" FOREIGN KEY ("workspace_id", "warehouse_id") REFERENCES "warehouses"("workspace_id", "id"),
  CONSTRAINT "org_stock_balances_prod_fk" FOREIGN KEY ("workspace_id", "product_id") REFERENCES "products"("workspace_id", "id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_stock_balances_deficit_idx" ON "org_stock_balances" ("workspace_id", "organization_id") WHERE ("qty" < 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "intercompany_settlements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "seller_organization_id" uuid NOT NULL,
  "buyer_organization_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "date" date NOT NULL,
  "kind" text NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ic_settlements_seller_fk" FOREIGN KEY ("workspace_id", "seller_organization_id") REFERENCES "organizations"("workspace_id", "id"),
  CONSTRAINT "ic_settlements_buyer_fk" FOREIGN KEY ("workspace_id", "buyer_organization_id") REFERENCES "organizations"("workspace_id", "id"),
  CONSTRAINT "ic_settlements_doc_fk" FOREIGN KEY ("workspace_id", "document_id") REFERENCES "documents"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "ic_settlements_kind_chk" CHECK ("kind" IN ('transfer','payment')),
  CONSTRAINT "ic_settlements_diff_chk" CHECK ("seller_organization_id" <> "buyer_organization_id"),
  CONSTRAINT "ic_settlements_amount_chk" CHECK ("amount" <> 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ic_settlements_pair_idx" ON "intercompany_settlements" ("workspace_id", "seller_organization_id", "buyer_organization_id", "date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ic_settlements_doc_idx" ON "intercompany_settlements" ("document_id");
--> statement-breakpoint
ALTER TABLE "intercompany_rules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "org_stock_moves" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "org_stock_balances" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "intercompany_settlements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'intercompany_rules' AND policyname = 'tenant_isolation') THEN
    CREATE POLICY "tenant_isolation" ON "intercompany_rules" USING ("workspace_id" = current_setting('app.workspace_id', true)::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_stock_moves' AND policyname = 'tenant_isolation') THEN
    CREATE POLICY "tenant_isolation" ON "org_stock_moves" USING ("workspace_id" = current_setting('app.workspace_id', true)::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'org_stock_balances' AND policyname = 'tenant_isolation') THEN
    CREATE POLICY "tenant_isolation" ON "org_stock_balances" USING ("workspace_id" = current_setting('app.workspace_id', true)::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'intercompany_settlements' AND policyname = 'tenant_isolation') THEN
    CREATE POLICY "tenant_isolation" ON "intercompany_settlements" USING ("workspace_id" = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
