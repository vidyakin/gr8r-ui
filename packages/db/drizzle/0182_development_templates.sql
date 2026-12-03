CREATE TABLE finish_stages (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    color text DEFAULT 'slate' NOT NULL,
    default_checklist jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finish_stages_ws_id_uq UNIQUE (workspace_id, id)
);
--> statement-breakpoint
CREATE TABLE finish_packages (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    description text DEFAULT '' NOT NULL,
    archived_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finish_packages_ws_id_uq UNIQUE (workspace_id, id)
);
--> statement-breakpoint
CREATE TABLE finish_package_items (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    package_id uuid NOT NULL,
    stage_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    kind text DEFAULT 'work' NOT NULL,
    name text NOT NULL,
    product_id uuid,
    unit_code text DEFAULT '796' NOT NULL,
    calc_basis text DEFAULT 'per_total_m2' NOT NULL,
    norm_qty numeric(18, 4) DEFAULT 1 NOT NULL,
    waste_pct numeric(5, 2) DEFAULT 0 NOT NULL,
    price numeric(18, 2) DEFAULT 0 NOT NULL,
    cost_price numeric(18, 2) DEFAULT 0 NOT NULL,
    labor_hours numeric(18, 3) DEFAULT 0 NOT NULL,
    note text DEFAULT '' NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finish_package_items_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT finish_package_items_kind_chk CHECK (kind IN ('work', 'material', 'subcontract', 'other')),
    CONSTRAINT finish_package_items_basis_chk CHECK (calc_basis IN ('per_total_m2', 'per_floor_m2', 'per_wall_m2', 'per_ceiling_m2', 'per_wet_m2', 'per_room', 'fixed_per_unit')),
    CONSTRAINT finish_package_items_nums_chk CHECK (norm_qty >= 0 AND waste_pct >= 0 AND waste_pct <= 100 AND price >= 0 AND cost_price >= 0 AND labor_hours >= 0)
);
--> statement-breakpoint
ALTER TABLE finish_stages ADD CONSTRAINT finish_stages_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE finish_packages ADD CONSTRAINT finish_packages_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE finish_package_items ADD CONSTRAINT finish_package_items_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE finish_package_items ADD CONSTRAINT finish_package_items_package_fk FOREIGN KEY (workspace_id, package_id) REFERENCES public.finish_packages(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE finish_package_items ADD CONSTRAINT finish_package_items_stage_fk FOREIGN KEY (workspace_id, stage_id) REFERENCES public.finish_stages(workspace_id, id) ON DELETE SET NULL (stage_id);
--> statement-breakpoint
ALTER TABLE finish_package_items ADD CONSTRAINT finish_package_items_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id) ON DELETE SET NULL (product_id);
--> statement-breakpoint
ALTER TABLE object_units ADD CONSTRAINT object_units_finish_package_fk FOREIGN KEY (workspace_id, finish_package_id) REFERENCES public.finish_packages(workspace_id, id) ON DELETE SET NULL (finish_package_id);
--> statement-breakpoint
CREATE UNIQUE INDEX finish_stages_ws_code_uq ON finish_stages (workspace_id, lower(code));
--> statement-breakpoint
CREATE UNIQUE INDEX finish_packages_ws_code_uq ON finish_packages (workspace_id, lower(code)) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE INDEX finish_package_items_pkg_idx ON finish_package_items (workspace_id, package_id, sort_order);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.finish_stages'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.finish_packages'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.finish_package_items'::regclass);
