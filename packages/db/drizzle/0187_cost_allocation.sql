-- Задача 1185: «Распределение затрат» по отчёту переработчика.
-- Документ меняет себестоимость уже оприходованной продукции отчёта: шапка с способом распределения
-- и доли по строкам выпуска. Движений склада нет.
CREATE TABLE cost_allocations (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    document_id uuid NOT NULL,
    processor_report_id uuid NOT NULL,
    method text DEFAULT 'by_qty' NOT NULL,
    cost_item_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cost_allocations_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT cost_allocations_method_chk CHECK (method IN ('by_amount', 'by_qty', 'by_weight', 'manual'))
);
--> statement-breakpoint
CREATE TABLE cost_allocation_lines (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    document_id uuid NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    base_document_line_id uuid NOT NULL,
    product_id uuid NOT NULL,
    qty numeric(18, 3) DEFAULT '0' NOT NULL,
    base_amount numeric(18, 2) DEFAULT '0' NOT NULL,
    weight numeric(18, 3) DEFAULT '0' NOT NULL,
    amount numeric(18, 2) DEFAULT '0' NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cost_allocation_lines_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT cost_allocation_lines_qty_chk CHECK (qty >= 0 AND base_amount >= 0 AND weight >= 0)
);
--> statement-breakpoint
ALTER TABLE cost_allocations ADD CONSTRAINT cost_allocations_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE cost_allocations ADD CONSTRAINT cost_allocations_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE cost_allocations ADD CONSTRAINT cost_allocations_report_fk FOREIGN KEY (workspace_id, processor_report_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE cost_allocations ADD CONSTRAINT cost_allocations_cost_item_fk FOREIGN KEY (workspace_id, cost_item_id) REFERENCES public.cost_items(workspace_id, id) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE cost_allocation_lines ADD CONSTRAINT cost_allocation_lines_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE cost_allocation_lines ADD CONSTRAINT cost_allocation_lines_base_line_fk FOREIGN KEY (workspace_id, base_document_line_id) REFERENCES public.document_lines(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE cost_allocation_lines ADD CONSTRAINT cost_allocation_lines_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX cost_allocations_document_uq ON cost_allocations (workspace_id, document_id);
--> statement-breakpoint
CREATE INDEX cost_allocations_report_idx ON cost_allocations (workspace_id, processor_report_id);
--> statement-breakpoint
CREATE UNIQUE INDEX cost_allocation_lines_base_line_uq ON cost_allocation_lines (workspace_id, document_id, base_document_line_id);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.cost_allocations'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.cost_allocation_lines'::regclass);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_type_chk";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_type_chk" CHECK ("documents"."type" in ('quote','customer_order','invoice','realization','act','customer_return','supplier_order','receipt','supplier_return','stock_transfer','write_off','stock_posting','opening_stock','inventory_count','production_order','production','work_order','piecework_order','other_costs','material_allocation','tolling_receipt','tolling_report','tolling_return','sales_plan','service_day','cash_receipt','cash_payment','bank_receipt','bank_payment','advance_report','payment_request','opening_balance','payroll','payroll_statement','price_setting','landed_cost','cost_allocation'));
