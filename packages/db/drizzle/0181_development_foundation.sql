ALTER TABLE objects
    ADD COLUMN parent_id uuid,
    ADD COLUMN object_kind text DEFAULT 'standard' NOT NULL,
    ADD COLUMN lzk_policy text DEFAULT 'warn' NOT NULL,
    ADD COLUMN defect_act_policy text DEFAULT 'warn' NOT NULL;
--> statement-breakpoint
ALTER TABLE objects ADD CONSTRAINT objects_parent_fk FOREIGN KEY (workspace_id, parent_id) REFERENCES public.objects(workspace_id, id) ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE objects ADD CONSTRAINT objects_parent_self_chk CHECK (parent_id IS NULL OR parent_id <> id);
--> statement-breakpoint
ALTER TABLE objects ADD CONSTRAINT objects_kind_chk CHECK (object_kind IN ('standard', 'complex', 'building', 'section'));
--> statement-breakpoint
ALTER TABLE objects ADD CONSTRAINT objects_lzk_policy_chk CHECK (lzk_policy IN ('none', 'warn', 'block'));
--> statement-breakpoint
ALTER TABLE objects ADD CONSTRAINT objects_defect_act_policy_chk CHECK (defect_act_policy IN ('none', 'warn', 'block'));
--> statement-breakpoint
CREATE INDEX objects_ws_parent_idx ON objects (workspace_id, parent_id) WHERE parent_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE object_units (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    object_id uuid NOT NULL,
    entrance text DEFAULT '' NOT NULL,
    floor integer DEFAULT 1 NOT NULL,
    number text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    unit_kind text DEFAULT 'apartment' NOT NULL,
    layout_code text DEFAULT '' NOT NULL,
    finish_package_id uuid,
    total_area numeric(10, 2) DEFAULT 0 NOT NULL,
    floor_area numeric(10, 2) DEFAULT 0 NOT NULL,
    wall_area numeric(10, 2) DEFAULT 0 NOT NULL,
    ceiling_area numeric(10, 2) DEFAULT 0 NOT NULL,
    wet_zone_area numeric(10, 2) DEFAULT 0 NOT NULL,
    rooms_count integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'pending' NOT NULL,
    note text DEFAULT '' NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT object_units_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT object_units_kind_chk CHECK (unit_kind IN ('apartment', 'commercial', 'mop', 'parking')),
    CONSTRAINT object_units_status_chk CHECK (status IN ('pending', 'in_progress', 'inspection', 'accepted', 'handed_over')),
    CONSTRAINT object_units_areas_chk CHECK (total_area >= 0 AND floor_area >= 0 AND wall_area >= 0 AND ceiling_area >= 0 AND wet_zone_area >= 0 AND rooms_count >= 0)
);
--> statement-breakpoint
ALTER TABLE object_units ADD CONSTRAINT object_units_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE object_units ADD CONSTRAINT object_units_object_fk FOREIGN KEY (workspace_id, object_id) REFERENCES public.objects(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
CREATE UNIQUE INDEX object_units_ws_obj_ent_num_uq ON object_units (workspace_id, object_id, lower(entrance), lower(number));
--> statement-breakpoint
CREATE INDEX object_units_ws_object_floor_idx ON object_units (workspace_id, object_id, entrance, floor, sort_order);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.object_units'::regclass);
