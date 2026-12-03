CREATE TABLE unit_defects (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    object_id uuid NOT NULL,
    unit_id uuid NOT NULL,
    stage_id uuid,
    title text NOT NULL,
    description text DEFAULT '' NOT NULL,
    room_label text DEFAULT '' NOT NULL,
    severity text DEFAULT 'major' NOT NULL,
    status text DEFAULT 'open' NOT NULL,
    assigned_brigade_id uuid,
    assigned_subcontractor_id uuid,
    created_by uuid,
    verified_by uuid,
    due_date date,
    fixed_at timestamp with time zone,
    verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT unit_defects_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT unit_defects_severity_chk CHECK (severity IN ('minor', 'major', 'critical')),
    CONSTRAINT unit_defects_status_chk CHECK (status IN ('open', 'in_work', 'fixed', 'verified', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_object_fk FOREIGN KEY (workspace_id, object_id) REFERENCES public.objects(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_unit_fk FOREIGN KEY (workspace_id, unit_id) REFERENCES public.object_units(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_stage_fk FOREIGN KEY (workspace_id, stage_id) REFERENCES public.finish_stages(workspace_id, id) ON DELETE SET NULL (stage_id);
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_brigade_fk FOREIGN KEY (workspace_id, assigned_brigade_id) REFERENCES public.brigades(workspace_id, id) ON DELETE SET NULL (assigned_brigade_id);
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_subcontractor_fk FOREIGN KEY (workspace_id, assigned_subcontractor_id) REFERENCES public.companies(workspace_id, id) ON DELETE SET NULL (assigned_subcontractor_id);
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_created_by_fk FOREIGN KEY (workspace_id, created_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (created_by);
--> statement-breakpoint
ALTER TABLE unit_defects ADD CONSTRAINT unit_defects_verified_by_fk FOREIGN KEY (workspace_id, verified_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (verified_by);
--> statement-breakpoint
CREATE INDEX unit_defects_ws_obj_status_idx ON unit_defects (workspace_id, object_id, status);
--> statement-breakpoint
CREATE INDEX unit_defects_ws_unit_status_idx ON unit_defects (workspace_id, unit_id, status);
--> statement-breakpoint
CREATE INDEX unit_defects_ws_due_idx ON unit_defects (workspace_id, due_date) WHERE due_date IS NOT NULL;
--> statement-breakpoint
SELECT app_secure_tenant_table('public.unit_defects'::regclass);
