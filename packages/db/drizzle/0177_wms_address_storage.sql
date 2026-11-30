-- Адресное хранение WMS: зоны, стеллажи, расширение ячеек, правила размещения, ABC/XYZ-классы (задача 1218).
CREATE TABLE wms_zones (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'storage',
  priority integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_zones_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_zones_wh_id_uq UNIQUE (workspace_id, warehouse_id, id),
  CONSTRAINT wms_zones_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_zones_kind_chk CHECK (kind IN ('receiving','storage','picking','shipping','quarantine','cold','bulk')),
  CONSTRAINT wms_zones_code_chk CHECK (length(btrim(code)) BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX wms_zones_code_uq ON wms_zones (workspace_id, warehouse_id, lower(code));
--> statement-breakpoint
CREATE INDEX wms_zones_wh_idx ON wms_zones (workspace_id, warehouse_id, priority);
--> statement-breakpoint
CREATE TABLE wms_racks (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  zone_id uuid,
  code text NOT NULL,
  name text NOT NULL DEFAULT '',
  aisle text NOT NULL DEFAULT '',
  levels integer NOT NULL DEFAULT 1,
  cells_per_level integer NOT NULL DEFAULT 1,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_racks_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT wms_racks_wh_id_uq UNIQUE (workspace_id, warehouse_id, id),
  CONSTRAINT wms_racks_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_racks_zone_fk FOREIGN KEY (workspace_id, zone_id) REFERENCES public.wms_zones (workspace_id, id) ON DELETE SET NULL (zone_id),
  CONSTRAINT wms_racks_code_chk CHECK (length(btrim(code)) BETWEEN 1 AND 64),
  CONSTRAINT wms_racks_dims_chk CHECK (levels >= 1 AND cells_per_level >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX wms_racks_code_uq ON wms_racks (workspace_id, warehouse_id, lower(code));
--> statement-breakpoint
CREATE INDEX wms_racks_wh_idx ON wms_racks (workspace_id, warehouse_id, sort_order);
--> statement-breakpoint
ALTER TABLE warehouse_bins
  ADD COLUMN zone_id uuid,
  ADD COLUMN rack_id uuid,
  ADD COLUMN bin_type text NOT NULL DEFAULT 'shelf',
  ADD COLUMN sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN max_weight_kg numeric(12,3),
  ADD COLUMN max_volume_m3 numeric(12,3),
  ADD CONSTRAINT warehouse_bins_zone_fk FOREIGN KEY (workspace_id, zone_id) REFERENCES public.wms_zones (workspace_id, id) ON DELETE SET NULL (zone_id),
  ADD CONSTRAINT warehouse_bins_rack_fk FOREIGN KEY (workspace_id, rack_id) REFERENCES public.wms_racks (workspace_id, id) ON DELETE SET NULL (rack_id),
  ADD CONSTRAINT warehouse_bins_type_chk CHECK (bin_type IN ('shelf','pallet','floor','cell','dock')),
  ADD CONSTRAINT warehouse_bins_weight_chk CHECK (max_weight_kg IS NULL OR max_weight_kg >= 0),
  ADD CONSTRAINT warehouse_bins_volume_chk CHECK (max_volume_m3 IS NULL OR max_volume_m3 >= 0);
--> statement-breakpoint
CREATE INDEX warehouse_bins_zone_rack_idx ON warehouse_bins (workspace_id, warehouse_id, zone_id, rack_id, sort_order);
--> statement-breakpoint
CREATE TABLE wms_putaway_rules (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  name text NOT NULL,
  priority integer NOT NULL DEFAULT 100,
  product_id uuid,
  category_id uuid,
  abc_class text,
  xyz_class text,
  target_zone_id uuid,
  target_rack_id uuid,
  target_bin_id uuid,
  strategy text NOT NULL DEFAULT 'empty_first',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wms_putaway_rules_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_putaway_rules_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_putaway_rules_category_fk FOREIGN KEY (workspace_id, category_id) REFERENCES public.product_categories (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_putaway_rules_zone_fk FOREIGN KEY (workspace_id, target_zone_id) REFERENCES public.wms_zones (workspace_id, id) ON DELETE SET NULL (target_zone_id),
  CONSTRAINT wms_putaway_rules_rack_fk FOREIGN KEY (workspace_id, target_rack_id) REFERENCES public.wms_racks (workspace_id, id) ON DELETE SET NULL (target_rack_id),
  CONSTRAINT wms_putaway_rules_bin_fk FOREIGN KEY (workspace_id, target_bin_id) REFERENCES public.warehouse_bins (workspace_id, id) ON DELETE SET NULL (target_bin_id),
  CONSTRAINT wms_putaway_rules_abc_chk CHECK (abc_class IS NULL OR abc_class IN ('A','B','C')),
  CONSTRAINT wms_putaway_rules_xyz_chk CHECK (xyz_class IS NULL OR xyz_class IN ('X','Y','Z')),
  CONSTRAINT wms_putaway_rules_strategy_chk CHECK (strategy IN ('empty_first','consolidate','nearest_exit','max_capacity'))
);
--> statement-breakpoint
CREATE INDEX wms_putaway_rules_wh_idx ON wms_putaway_rules (workspace_id, warehouse_id, priority);
--> statement-breakpoint
CREATE TABLE wms_product_classes (
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  abc_class text NOT NULL,
  xyz_class text NOT NULL,
  demand_qty numeric(18,3) NOT NULL DEFAULT 0,
  demand_amount numeric(18,2) NOT NULL DEFAULT 0,
  cv numeric(10,4) NOT NULL DEFAULT 0,
  recommended_zone_kind text NOT NULL DEFAULT 'storage',
  calculated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, warehouse_id, product_id),
  CONSTRAINT wms_product_classes_warehouse_fk FOREIGN KEY (workspace_id, warehouse_id) REFERENCES public.warehouses (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_product_classes_product_fk FOREIGN KEY (workspace_id, product_id) REFERENCES public.products (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_product_classes_abc_chk CHECK (abc_class IN ('A','B','C')),
  CONSTRAINT wms_product_classes_xyz_chk CHECK (xyz_class IN ('X','Y','Z')),
  CONSTRAINT wms_product_classes_zone_kind_chk CHECK (recommended_zone_kind IN ('receiving','storage','picking','shipping','quarantine','cold','bulk'))
);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_zones'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_racks'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_putaway_rules'::regclass);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.wms_product_classes'::regclass);
--> statement-breakpoint
-- Перемещение внутри одного адресного склада (operation = 'transfer', target_warehouse_id = warehouse_id) разрешено при use_bins = true
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_transfer_chk;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_transfer_chk CHECK (
  operation NOT IN ('transfer', 'in_transit')
  OR (target_warehouse_id IS NOT NULL AND (operation = 'transfer' OR target_warehouse_id <> warehouse_id))
);
