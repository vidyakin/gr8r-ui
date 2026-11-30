ALTER TABLE products
    ADD COLUMN marking_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN marking_group text,
    ADD COLUMN gtin text,
    ADD COLUMN marking_kind text NOT NULL DEFAULT 'unit',
    ADD CONSTRAINT products_marking_kind_chk CHECK (marking_kind IN ('unit', 'set'));
--> statement-breakpoint
CREATE TABLE marking_settings (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    enabled_groups text[] DEFAULT '{}' NOT NULL,
    env text DEFAULT 'sandbox' NOT NULL,
    order_reserve_pct integer DEFAULT 5 NOT NULL,
    sync_hour integer DEFAULT 3 NOT NULL,
    oms_id_secret text,
    oms_connection_secret text,
    oms_token_secret text,
    api_key_secret text,
    true_token_secret text,
    true_token_expires_at timestamp with time zone,
    last_sync_at timestamp with time zone,
    last_sync_summary jsonb,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT marking_settings_ws_org_uq UNIQUE(workspace_id,organization_id),
    CONSTRAINT marking_settings_env_chk CHECK (marking_settings.env in ('sandbox','prod')),
    CONSTRAINT marking_settings_reserve_chk CHECK (marking_settings.order_reserve_pct between 0 and 100),
    CONSTRAINT marking_settings_hour_chk CHECK (marking_settings.sync_hour between 0 and 23)
);
--> statement-breakpoint
CREATE TABLE marking_codes (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    product_id uuid NOT NULL,
    gtin text NOT NULL,
    full_code text NOT NULL,
    short_code text NOT NULL,
    marking_group text NOT NULL,
    marking_kind text DEFAULT 'unit' NOT NULL,
    order_id uuid,
    batch_id uuid,
    production_doc_id uuid,
    production_line_id uuid,
    status text DEFAULT 'received' NOT NULL,
    owner_inn text,
    owner_changed_at timestamp with time zone,
    retired_at timestamp with time zone,
    retire_reason text,
    last_checked_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT marking_codes_ws_id_uq UNIQUE(workspace_id,id),
    CONSTRAINT marking_codes_ws_short_code_uq UNIQUE(workspace_id,short_code),
    CONSTRAINT marking_codes_kind_chk CHECK (marking_codes.marking_kind in ('unit','set')),
    CONSTRAINT marking_codes_status_chk CHECK (marking_codes.status in ('received','printed','applied','introduced','transferred','retired','rejected'))
);
--> statement-breakpoint
CREATE TABLE marking_events (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    code_id uuid NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    event_type text NOT NULL,
    from_status text,
    to_status text NOT NULL,
    document_id uuid,
    actor_id uuid,
    payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE marking_documents (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    doc_type text NOT NULL,
    marking_group text NOT NULL,
    source_doc_id uuid,
    external_doc_id text,
    status text DEFAULT 'draft' NOT NULL,
    payload jsonb,
    signature_hash text,
    error_message text,
    codes_count integer DEFAULT 0 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT marking_documents_ws_id_uq UNIQUE(workspace_id,id),
    CONSTRAINT marking_documents_type_chk CHECK (marking_documents.doc_type in ('utilisation','introduce','retire')),
    CONSTRAINT marking_documents_status_chk CHECK (marking_documents.status in ('draft','sent','processing','accepted','rejected'))
);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products(workspace_id, id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_order_fk FOREIGN KEY (workspace_id, order_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (order_id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_batch_fk FOREIGN KEY (workspace_id, batch_id) REFERENCES public.stock_batches(workspace_id, id) ON DELETE SET NULL (batch_id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_production_doc_fk FOREIGN KEY (workspace_id, production_doc_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (production_doc_id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_production_line_fk FOREIGN KEY (workspace_id, production_line_id) REFERENCES public.document_lines(workspace_id, id) ON DELETE SET NULL (production_line_id);
--> statement-breakpoint
ALTER TABLE marking_documents ADD CONSTRAINT marking_documents_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_documents ADD CONSTRAINT marking_documents_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id);
--> statement-breakpoint
ALTER TABLE marking_documents ADD CONSTRAINT marking_documents_source_doc_fk FOREIGN KEY (workspace_id, source_doc_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (source_doc_id);
--> statement-breakpoint
ALTER TABLE marking_documents ADD CONSTRAINT marking_documents_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
ALTER TABLE marking_events ADD CONSTRAINT marking_events_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_events ADD CONSTRAINT marking_events_code_fk FOREIGN KEY (workspace_id, code_id) REFERENCES public.marking_codes(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_events ADD CONSTRAINT marking_events_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (document_id);
--> statement-breakpoint
ALTER TABLE marking_events ADD CONSTRAINT marking_events_actor_fk FOREIGN KEY (workspace_id, actor_id) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (actor_id);
--> statement-breakpoint
ALTER TABLE marking_settings ADD CONSTRAINT marking_settings_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_settings ADD CONSTRAINT marking_settings_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX marking_codes_group_status_idx ON marking_codes (workspace_id, organization_id, marking_group, status);
--> statement-breakpoint
CREATE INDEX marking_codes_product_idx ON marking_codes (workspace_id, product_id);
--> statement-breakpoint
CREATE INDEX marking_codes_batch_idx ON marking_codes (workspace_id, batch_id);
--> statement-breakpoint
CREATE INDEX marking_documents_source_idx ON marking_documents (workspace_id, source_doc_id);
--> statement-breakpoint
CREATE INDEX marking_events_code_seq_idx ON marking_events (workspace_id, code_id, seq);
--> statement-breakpoint
CREATE INDEX marking_events_document_idx ON marking_events (workspace_id, document_id);
--> statement-breakpoint
CREATE INDEX products_ws_gtin_idx ON products (workspace_id, gtin) WHERE products.gtin is not null;
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_settings'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_codes'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_events'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_documents'::regclass);
