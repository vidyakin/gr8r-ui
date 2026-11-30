CREATE TABLE marking_orders (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    product_id uuid NOT NULL,
    marking_group text NOT NULL,
    gtin text NOT NULL,
    quantity integer NOT NULL,
    serial_method text DEFAULT 'operator' NOT NULL,
    production_order_id uuid,
    external_order_id text,
    buffer_status text,
    status text DEFAULT 'draft' NOT NULL,
    received_count integer DEFAULT 0 NOT NULL,
    error_message text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT marking_orders_ws_id_uq UNIQUE(workspace_id,id),
    CONSTRAINT marking_orders_status_chk CHECK (marking_orders.status in ('draft','sent','polling','received','failed','cancelled')),
    CONSTRAINT marking_orders_serial_method_chk CHECK (marking_orders.serial_method in ('operator')),
    CONSTRAINT marking_orders_quantity_chk CHECK (marking_orders.quantity > 0 and marking_orders.received_count >= 0 and marking_orders.received_count <= marking_orders.quantity)
);
--> statement-breakpoint
ALTER TABLE marking_orders ADD CONSTRAINT marking_orders_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_orders ADD CONSTRAINT marking_orders_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id);
--> statement-breakpoint
ALTER TABLE marking_orders ADD CONSTRAINT marking_orders_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
ALTER TABLE marking_orders ADD CONSTRAINT marking_orders_production_order_fk FOREIGN KEY (workspace_id, production_order_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (production_order_id);
--> statement-breakpoint
ALTER TABLE marking_orders ADD CONSTRAINT marking_orders_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
CREATE UNIQUE INDEX marking_orders_external_uq ON marking_orders (workspace_id, external_order_id) WHERE marking_orders.external_order_id is not null;
--> statement-breakpoint
CREATE INDEX marking_orders_org_status_idx ON marking_orders (workspace_id, organization_id, status);
--> statement-breakpoint
CREATE INDEX marking_orders_product_idx ON marking_orders (workspace_id, product_id);
--> statement-breakpoint
ALTER TABLE marking_codes DROP CONSTRAINT marking_codes_order_fk;
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_order_fk FOREIGN KEY (workspace_id, order_id) REFERENCES public.marking_orders(workspace_id, id) ON DELETE SET NULL (order_id);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_orders'::regclass);