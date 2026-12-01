-- Ордерная схема WMS: приходные/расходные ордера, строки, задания и волны отбора (задача 1219).
CREATE TABLE wms_waves (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  strategy text NOT NULL DEFAULT 'by_order',
  priority integer NOT NULL DEFAULT 100,
  note text NOT NULL DEFAULT '',
  released_at timestamptz,
  completed_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_waves_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_waves_wh_id_uq UNIQUE (workspace_id, warehouse_id, id),
  CONSTRAINT wms_waves_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_waves_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members (workspace_id, id) ON DELETE SET NULL (created_by),
  CONSTRAINT wms_waves_status_chk CHECK (status IN ('draft','released','in_progress','completed','cancelled')),
  CONSTRAINT wms_waves_strategy_chk CHECK (strategy IN ('by_order','batch','zone')),
  CONSTRAINT wms_waves_code_chk CHECK (length(btrim(code)) BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX wms_waves_code_uq ON wms_waves (workspace_id, warehouse_id, lower(code));
--> statement-breakpoint
CREATE INDEX wms_waves_wh_status_idx ON wms_waves (workspace_id, warehouse_id, status, created_at DESC);
--> statement-breakpoint
CREATE TABLE wms_orders (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  kind text NOT NULL,
  number text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  document_id uuid,
  wave_id uuid,
  priority integer NOT NULL DEFAULT 100,
  note text NOT NULL DEFAULT '',
  completed_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_orders_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_orders_wh_id_uq UNIQUE (workspace_id, warehouse_id, id),
  CONSTRAINT wms_orders_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_orders_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.documents (workspace_id, id) ON DELETE SET NULL (document_id),
  CONSTRAINT wms_orders_wave_fk FOREIGN KEY (workspace_id, wave_id) REFERENCES public.wms_waves (workspace_id, id) ON DELETE SET NULL (wave_id),
  CONSTRAINT wms_orders_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members (workspace_id, id) ON DELETE SET NULL (created_by),
  CONSTRAINT wms_orders_kind_chk CHECK (kind IN ('inbound','outbound')),
  CONSTRAINT wms_orders_status_chk CHECK (status IN ('draft','in_progress','completed','cancelled')),
  CONSTRAINT wms_orders_wave_kind_chk CHECK (wave_id IS NULL OR kind = 'outbound'),
  CONSTRAINT wms_orders_number_chk CHECK (length(btrim(number)) BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX wms_orders_number_uq ON wms_orders (workspace_id, warehouse_id, lower(number));
--> statement-breakpoint
CREATE INDEX wms_orders_wh_kind_status_idx ON wms_orders (workspace_id, warehouse_id, kind, status, created_at DESC);
--> statement-breakpoint
CREATE INDEX wms_orders_wave_idx ON wms_orders (workspace_id, wave_id) WHERE wave_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX wms_orders_doc_idx ON wms_orders (workspace_id, document_id) WHERE document_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE wms_order_lines (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  product_id uuid NOT NULL,
  planned_qty numeric(18,3) NOT NULL,
  fact_qty numeric(18,3) NOT NULL DEFAULT 0,
  bin_id uuid,
  batch_number text,
  serial_number text,
  document_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_order_lines_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_order_lines_order_fk FOREIGN KEY (workspace_id, order_id) REFERENCES public.wms_orders (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_order_lines_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT wms_order_lines_bin_fk FOREIGN KEY (workspace_id, bin_id) REFERENCES public.warehouse_bins (workspace_id, id) ON DELETE SET NULL (bin_id),
  CONSTRAINT wms_order_lines_doc_line_fk FOREIGN KEY (workspace_id, document_line_id) REFERENCES public.document_lines (workspace_id, id) ON DELETE SET NULL (document_line_id),
  CONSTRAINT wms_order_lines_qty_chk CHECK (planned_qty > 0 AND fact_qty >= 0)
);
--> statement-breakpoint
CREATE INDEX wms_order_lines_order_idx ON wms_order_lines (workspace_id, order_id, sort_order);
--> statement-breakpoint
CREATE TABLE wms_tasks (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  priority integer NOT NULL DEFAULT 100,
  order_id uuid,
  order_line_id uuid,
  wave_id uuid,
  product_id uuid NOT NULL,
  from_bin_id uuid,
  to_bin_id uuid,
  planned_qty numeric(18,3) NOT NULL,
  fact_qty numeric(18,3) NOT NULL DEFAULT 0,
  batch_number text,
  serial_number text,
  assignee_id uuid,
  note text NOT NULL DEFAULT '',
  started_at timestamptz,
  completed_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_tasks_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_tasks_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_tasks_order_fk FOREIGN KEY (workspace_id, order_id) REFERENCES public.wms_orders (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_tasks_order_line_fk FOREIGN KEY (workspace_id, order_line_id) REFERENCES public.wms_order_lines (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_tasks_wave_fk FOREIGN KEY (workspace_id, wave_id) REFERENCES public.wms_waves (workspace_id, id) ON DELETE SET NULL (wave_id),
  CONSTRAINT wms_tasks_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products (workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT wms_tasks_from_bin_fk FOREIGN KEY (workspace_id, from_bin_id) REFERENCES public.warehouse_bins (workspace_id, id) ON DELETE SET NULL (from_bin_id),
  CONSTRAINT wms_tasks_to_bin_fk FOREIGN KEY (workspace_id, to_bin_id) REFERENCES public.warehouse_bins (workspace_id, id) ON DELETE SET NULL (to_bin_id),
  CONSTRAINT wms_tasks_assignee_fk FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.members (workspace_id, id) ON DELETE SET NULL (assignee_id),
  CONSTRAINT wms_tasks_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members (workspace_id, id) ON DELETE SET NULL (created_by),
  CONSTRAINT wms_tasks_kind_chk CHECK (kind IN ('receive','putaway','pick','pack')),
  CONSTRAINT wms_tasks_status_chk CHECK (status IN ('pending','assigned','in_progress','done','cancelled')),
  CONSTRAINT wms_tasks_qty_chk CHECK (planned_qty > 0 AND fact_qty >= 0)
);
--> statement-breakpoint
CREATE INDEX wms_tasks_wh_status_idx ON wms_tasks (workspace_id, warehouse_id, status, priority, created_at);
--> statement-breakpoint
CREATE INDEX wms_tasks_order_idx ON wms_tasks (workspace_id, order_id) WHERE order_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX wms_tasks_wave_idx ON wms_tasks (workspace_id, wave_id) WHERE wave_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX wms_tasks_assignee_idx ON wms_tasks (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_waves'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_orders'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_order_lines'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_tasks'::regclass);
