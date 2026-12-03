CREATE TABLE object_material_limits (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    object_id uuid NOT NULL,
    unit_id uuid,
    entrance text DEFAULT '' NOT NULL,
    floor integer,
    brigade_id uuid,
    product_id uuid NOT NULL,
    unit_code text DEFAULT '796' NOT NULL,
    limit_qty numeric(18, 3) DEFAULT 0 NOT NULL,
    extra_approved_qty numeric(18, 3) DEFAULT 0 NOT NULL,
    extra_approved_by uuid,
    extra_reason text DEFAULT '' NOT NULL,
    issued_qty numeric(18, 3) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT object_material_limits_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT object_material_limits_qty_chk CHECK (limit_qty >= 0 AND extra_approved_qty >= 0 AND issued_qty >= 0)
);
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_object_fk FOREIGN KEY (workspace_id, object_id) REFERENCES public.objects(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_unit_fk FOREIGN KEY (workspace_id, unit_id) REFERENCES public.object_units(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_brigade_fk FOREIGN KEY (workspace_id, brigade_id) REFERENCES public.brigades(workspace_id, id) ON DELETE SET NULL (brigade_id);
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
ALTER TABLE object_material_limits ADD CONSTRAINT object_material_limits_extra_by_fk FOREIGN KEY (workspace_id, extra_approved_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (extra_approved_by);
--> statement-breakpoint
CREATE INDEX object_material_limits_ws_obj_idx ON object_material_limits (workspace_id, object_id, product_id);
--> statement-breakpoint
CREATE INDEX object_material_limits_ws_unit_idx ON object_material_limits (workspace_id, unit_id) WHERE unit_id IS NOT NULL;
--> statement-breakpoint
SELECT app_secure_tenant_table('public.object_material_limits'::regclass);
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN object_unit_id uuid;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_object_unit_fk FOREIGN KEY (workspace_id, object_unit_id) REFERENCES public.object_units(workspace_id, id) ON DELETE SET NULL (object_unit_id);
--> statement-breakpoint
CREATE INDEX documents_object_unit_idx ON documents (workspace_id, object_unit_id) WHERE object_unit_id IS NOT NULL;
