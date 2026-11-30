-- Интеграция ТК и перевозчиков (задача 1215): привязка провайдера к способу доставки,
-- отправления ТК (трекинг, этикетки, суммы) и строки сверки счетов ТК.
ALTER TABLE delivery_methods
    ADD COLUMN carrier_provider text,
    ADD COLUMN carrier_tariff_code text;
--> statement-breakpoint
CREATE TABLE delivery_shipments (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    delivery_id uuid NOT NULL,
    provider text NOT NULL,
    external_id text DEFAULT '' NOT NULL,
    tracking_number text DEFAULT '' NOT NULL,
    tariff_code text,
    pickup_point_code text,
    pickup_point_address text,
    carrier_status text DEFAULT '' NOT NULL,
    quoted_price numeric(18,2),
    billed_amount numeric(18,2),
    reconcile_status text DEFAULT 'pending' NOT NULL,
    reconcile_diff numeric(18,2),
    label_mime text,
    label_data text,
    tracking_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    last_synced_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT delivery_shipments_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT delivery_shipments_delivery_uq UNIQUE (workspace_id, delivery_id),
    CONSTRAINT delivery_shipments_reconcile_chk CHECK (reconcile_status IN ('pending', 'matched', 'mismatch')),
    CONSTRAINT delivery_shipments_delivery_fk FOREIGN KEY (workspace_id, delivery_id) REFERENCES public.deliveries(workspace_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX delivery_shipments_tracking_idx ON delivery_shipments (workspace_id, tracking_number);
--> statement-breakpoint
CREATE INDEX delivery_shipments_provider_sync_idx ON delivery_shipments (workspace_id, provider, last_synced_at);
--> statement-breakpoint
CREATE TABLE delivery_carrier_reconciliations (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    provider text NOT NULL,
    invoice_number text DEFAULT '' NOT NULL,
    period_from date NOT NULL,
    period_to date NOT NULL,
    tracking_number text DEFAULT '' NOT NULL,
    external_id text,
    shipment_id uuid,
    expected_amount numeric(18,2),
    billed_amount numeric(18,2) NOT NULL,
    diff_amount numeric(18,2) DEFAULT '0' NOT NULL,
    status text NOT NULL,
    raw jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT delivery_carrier_reconciliations_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT delivery_carrier_reconciliations_status_chk CHECK (status IN ('matched', 'mismatch', 'unmatched')),
    CONSTRAINT delivery_carrier_reconciliations_shipment_fk FOREIGN KEY (workspace_id, shipment_id) REFERENCES public.delivery_shipments(workspace_id, id) ON DELETE SET NULL (shipment_id)
);
--> statement-breakpoint
CREATE INDEX delivery_carrier_rec_provider_idx ON delivery_carrier_reconciliations (workspace_id, provider, created_at);
--> statement-breakpoint
CREATE INDEX delivery_carrier_rec_shipment_idx ON delivery_carrier_reconciliations (workspace_id, shipment_id);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.delivery_shipments'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.delivery_carrier_reconciliations'::regclass);
