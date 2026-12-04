ALTER TABLE payroll_kinds DROP CONSTRAINT IF EXISTS payroll_kinds_base_chk;
--> statement-breakpoint
ALTER TABLE payroll_kinds ADD CONSTRAINT payroll_kinds_base_chk CHECK (base_type IN ('salary', 'piecework', 'sales_percent', 'bonus', 'one_time', 'deduction', 'trip_piecework', 'trip_km', 'trip_stop', 'trip_perdiem', 'profit_share'));
--> statement-breakpoint
CREATE TABLE profit_split_rules (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    product_kind_id uuid,
    name text NOT NULL,
    manager_pct numeric(5, 2) DEFAULT 0 NOT NULL,
    executors_pct numeric(5, 2) DEFAULT 0 NOT NULL,
    pool_split_mode text DEFAULT 'equal' NOT NULL,
    valid_from date NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT profit_split_rules_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT profit_split_rules_pct_chk CHECK (manager_pct >= 0 AND executors_pct >= 0 AND (manager_pct + executors_pct) <= 100),
    CONSTRAINT profit_split_rules_mode_chk CHECK (pool_split_mode IN ('equal', 'proportional'))
);
--> statement-breakpoint
CREATE TABLE profit_share_allocations (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    source_document_id uuid NOT NULL,
    payroll_document_id uuid NOT NULL,
    member_id uuid NOT NULL,
    role_kind text NOT NULL,
    base_profit numeric(18, 2) DEFAULT 0 NOT NULL,
    pct numeric(5, 2) DEFAULT 0 NOT NULL,
    amount numeric(18, 2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT profit_share_allocations_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT profit_share_allocations_role_chk CHECK (role_kind IN ('manager', 'executor'))
);
--> statement-breakpoint
ALTER TABLE profit_split_rules ADD CONSTRAINT profit_split_rules_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE profit_split_rules ADD CONSTRAINT profit_split_rules_kind_fk FOREIGN KEY (workspace_id, product_kind_id) REFERENCES public.product_kinds(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE profit_share_allocations ADD CONSTRAINT profit_share_allocations_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE profit_share_allocations ADD CONSTRAINT profit_share_allocations_source_doc_fk FOREIGN KEY (workspace_id, source_document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE profit_share_allocations ADD CONSTRAINT profit_share_allocations_payroll_doc_fk FOREIGN KEY (workspace_id, payroll_document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE profit_share_allocations ADD CONSTRAINT profit_share_allocations_member_fk FOREIGN KEY (workspace_id, member_id) REFERENCES public.members(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
CREATE UNIQUE INDEX profit_split_rules_ws_kind_valid_uq ON profit_split_rules (workspace_id, coalesce(product_kind_id, '00000000-0000-0000-0000-000000000000'::uuid), valid_from);
--> statement-breakpoint
CREATE INDEX profit_share_allocations_source_idx ON profit_share_allocations (workspace_id, source_document_id);
--> statement-breakpoint
CREATE INDEX profit_share_allocations_payroll_idx ON profit_share_allocations (workspace_id, payroll_document_id);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.profit_split_rules'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.profit_share_allocations'::regclass);
