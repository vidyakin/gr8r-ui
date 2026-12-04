ALTER TABLE production_operations ADD COLUMN IF NOT EXISTS subcontract_order_id uuid;
--> statement-breakpoint
CREATE TABLE production_operation_materials (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    document_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    component_id uuid NOT NULL,
    product_id uuid NOT NULL,
    qty numeric(18, 3) DEFAULT '0' NOT NULL,
    cost numeric(18, 4) DEFAULT '0' NOT NULL,
    date date NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT production_operation_materials_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT production_operation_materials_qty_chk CHECK (qty > 0),
    CONSTRAINT production_operation_materials_cost_chk CHECK (cost >= 0)
);
--> statement-breakpoint
CREATE TABLE production_operation_outputs (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    document_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    item_id uuid NOT NULL,
    product_id uuid,
    qty numeric(18, 3) DEFAULT '0' NOT NULL,
    cost numeric(18, 4) DEFAULT '0' NOT NULL,
    date date NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT production_operation_outputs_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT production_operation_outputs_qty_chk CHECK (qty > 0),
    CONSTRAINT production_operation_outputs_cost_chk CHECK (cost >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX production_operation_materials_op_component_uq ON production_operation_materials (workspace_id, operation_id, component_id);
--> statement-breakpoint
CREATE INDEX production_operation_materials_document_idx ON production_operation_materials (workspace_id, document_id);
--> statement-breakpoint
CREATE INDEX production_operation_materials_operation_idx ON production_operation_materials (workspace_id, operation_id);
--> statement-breakpoint
CREATE UNIQUE INDEX production_operation_outputs_op_item_uq ON production_operation_outputs (workspace_id, operation_id, item_id);
--> statement-breakpoint
CREATE INDEX production_operation_outputs_document_idx ON production_operation_outputs (workspace_id, document_id);
--> statement-breakpoint
CREATE INDEX production_operation_outputs_operation_idx ON production_operation_outputs (workspace_id, operation_id);
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_operation_fk FOREIGN KEY (workspace_id, operation_id) REFERENCES public.production_operations(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_component_fk FOREIGN KEY (workspace_id, component_id) REFERENCES public.production_components(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
ALTER TABLE production_operation_materials ADD CONSTRAINT production_operation_materials_member_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_operation_fk FOREIGN KEY (workspace_id, operation_id) REFERENCES public.production_operations(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_item_fk FOREIGN KEY (workspace_id, item_id) REFERENCES public.manufactured_items(workspace_id, id);
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
ALTER TABLE production_operation_outputs ADD CONSTRAINT production_operation_outputs_member_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
ALTER TABLE production_operations ADD CONSTRAINT production_operations_subcontract_fk FOREIGN KEY (workspace_id, subcontract_order_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (subcontract_order_id);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.production_operation_materials'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.production_operation_outputs'::regclass);
