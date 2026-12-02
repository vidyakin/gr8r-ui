CREATE TABLE edo_connections (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    provider text NOT NULL,
    env text DEFAULT 'sandbox' NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    box_id text,
    fns_participant_id text,
    mchd_default_guid text,
    login_secret text,
    password_secret text,
    api_key_secret text,
    token_secret text,
    token_expires_at timestamp with time zone,
    sync_enabled boolean DEFAULT true NOT NULL,
    sync_interval_min integer DEFAULT 5 NOT NULL,
    last_event_cursor text,
    last_sync_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT edo_connections_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT edo_connections_ws_org_provider_uq UNIQUE (workspace_id, organization_id, provider),
    CONSTRAINT edo_connections_provider_chk CHECK (provider IN ('diadoc', 'sbis', 'edo_lite', 'fake')),
    CONSTRAINT edo_connections_env_chk CHECK (env IN ('sandbox', 'production')),
    CONSTRAINT edo_connections_sync_interval_chk CHECK (sync_interval_min BETWEEN 1 AND 1440)
);
--> statement-breakpoint
CREATE TABLE edo_counterparty_boxes (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    counterparty_id uuid NOT NULL,
    provider text NOT NULL,
    box_id text,
    fns_participant_id text,
    roaming_status text DEFAULT 'not_found' NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT edo_counterparty_boxes_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT edo_counterparty_boxes_ws_cp_provider_uq UNIQUE (workspace_id, counterparty_id, provider),
    CONSTRAINT edo_counterparty_boxes_provider_chk CHECK (provider IN ('diadoc', 'sbis', 'edo_lite', 'fake')),
    CONSTRAINT edo_counterparty_boxes_roaming_chk CHECK (roaming_status IN ('active', 'invited', 'not_found', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE edo_documents (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    counterparty_id uuid,
    source_doc_id uuid,
    direction text NOT NULL,
    doc_type text NOT NULL,
    upd_function text,
    status text DEFAULT 'draft' NOT NULL,
    external_message_id text,
    external_entity_id text,
    file_name text,
    doc_number text,
    doc_date date,
    total_amount numeric(18, 2),
    content_attachment_id uuid,
    signature_attachment_id uuid,
    title2_attachment_id uuid,
    mchd_guid text,
    rejection_reason text,
    last_error text,
    sent_at timestamp with time zone,
    signed_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT edo_documents_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT edo_documents_direction_chk CHECK (direction IN ('out', 'in')),
    CONSTRAINT edo_documents_type_chk CHECK (doc_type IN ('upd', 'ukd', 'nonformal')),
    CONSTRAINT edo_documents_upd_fn_chk CHECK (upd_function IS NULL OR upd_function IN ('СЧФДОП', 'ДОП')),
    CONSTRAINT edo_documents_status_chk CHECK (status IN ('draft', 'prepared', 'sent', 'delivered', 'awaiting_sign', 'signed', 'rejected', 'amendment_requested', 'revoked', 'error'))
);
--> statement-breakpoint
CREATE TABLE edo_events (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    edo_doc_id uuid NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    event_type text NOT NULL,
    status_from text,
    status_to text NOT NULL,
    external_event_id text,
    actor_id uuid,
    payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE edo_sync_runs (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    trigger text DEFAULT 'scheduled' NOT NULL,
    status text DEFAULT 'running' NOT NULL,
    fetched_count integer DEFAULT 0 NOT NULL,
    updated_count integer DEFAULT 0 NOT NULL,
    error_text text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT edo_sync_runs_trigger_chk CHECK (trigger IN ('scheduled', 'manual')),
    CONSTRAINT edo_sync_runs_status_chk CHECK (status IN ('running', 'ok', 'auth_expired', 'error'))
);
--> statement-breakpoint
ALTER TABLE edo_connections ADD CONSTRAINT edo_connections_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_connections ADD CONSTRAINT edo_connections_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_counterparty_boxes ADD CONSTRAINT edo_counterparty_boxes_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_counterparty_boxes ADD CONSTRAINT edo_counterparty_boxes_cp_fk FOREIGN KEY (workspace_id, counterparty_id) REFERENCES public.companies(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_conn_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.edo_connections(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_cp_fk FOREIGN KEY (workspace_id, counterparty_id) REFERENCES public.companies(workspace_id, id) ON DELETE SET NULL (counterparty_id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_source_doc_fk FOREIGN KEY (workspace_id, source_doc_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (source_doc_id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_content_att_fk FOREIGN KEY (workspace_id, content_attachment_id) REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (content_attachment_id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_sig_att_fk FOREIGN KEY (workspace_id, signature_attachment_id) REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (signature_attachment_id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_title2_att_fk FOREIGN KEY (workspace_id, title2_attachment_id) REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (title2_attachment_id);
--> statement-breakpoint
ALTER TABLE edo_documents ADD CONSTRAINT edo_documents_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
ALTER TABLE edo_events ADD CONSTRAINT edo_events_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_events ADD CONSTRAINT edo_events_doc_fk FOREIGN KEY (workspace_id, edo_doc_id) REFERENCES public.edo_documents(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_events ADD CONSTRAINT edo_events_actor_fk FOREIGN KEY (workspace_id, actor_id) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (actor_id);
--> statement-breakpoint
ALTER TABLE edo_sync_runs ADD CONSTRAINT edo_sync_runs_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE edo_sync_runs ADD CONSTRAINT edo_sync_runs_conn_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.edo_connections(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
CREATE UNIQUE INDEX edo_documents_ext_entity_uq ON edo_documents (workspace_id, connection_id, external_entity_id) WHERE external_entity_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX edo_documents_source_idx ON edo_documents (workspace_id, source_doc_id) WHERE source_doc_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX edo_documents_org_dir_status_idx ON edo_documents (workspace_id, organization_id, direction, status);
--> statement-breakpoint
CREATE INDEX edo_events_doc_seq_idx ON edo_events (workspace_id, edo_doc_id, seq);
--> statement-breakpoint
CREATE UNIQUE INDEX edo_sync_runs_running_uq ON edo_sync_runs (workspace_id, connection_id) WHERE status = 'running';
--> statement-breakpoint
CREATE INDEX edo_sync_runs_conn_started_idx ON edo_sync_runs (workspace_id, connection_id, started_at DESC);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.edo_connections'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.edo_counterparty_boxes'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.edo_documents'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.edo_events'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.edo_sync_runs'::regclass);
