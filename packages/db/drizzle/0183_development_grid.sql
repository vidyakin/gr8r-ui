CREATE TABLE unit_stage_progress (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    unit_id uuid NOT NULL,
    stage_id uuid NOT NULL,
    status text DEFAULT 'not_started' NOT NULL,
    brigade_id uuid,
    subcontractor_id uuid,
    foreman_id uuid,
    planned_start date,
    planned_end date,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    accepted_at timestamp with time zone,
    accepted_by uuid,
    checklist_state jsonb DEFAULT '[]'::jsonb NOT NULL,
    act_id uuid,
    sub_act_id uuid,
    note text DEFAULT '' NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT unit_stage_progress_ws_id_uq UNIQUE (workspace_id, id),
    CONSTRAINT unit_stage_progress_ws_unit_stage_uq UNIQUE (workspace_id, unit_id, stage_id),
    CONSTRAINT unit_stage_progress_status_chk CHECK (status IN ('not_started', 'in_progress', 'ready_for_inspection', 'rework', 'accepted'))
);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_workspace_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_unit_fk FOREIGN KEY (workspace_id, unit_id) REFERENCES public.object_units(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_stage_fk FOREIGN KEY (workspace_id, stage_id) REFERENCES public.finish_stages(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_brigade_fk FOREIGN KEY (workspace_id, brigade_id) REFERENCES public.brigades(workspace_id, id) ON DELETE SET NULL (brigade_id);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_subcontractor_fk FOREIGN KEY (workspace_id, subcontractor_id) REFERENCES public.companies(workspace_id, id) ON DELETE SET NULL (subcontractor_id);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_foreman_fk FOREIGN KEY (workspace_id, foreman_id) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (foreman_id);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_accepted_by_fk FOREIGN KEY (workspace_id, accepted_by) REFERENCES public.members(workspace_id, id) ON DELETE SET NULL (accepted_by);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_act_fk FOREIGN KEY (workspace_id, act_id) REFERENCES public.object_acts(workspace_id, id) ON DELETE SET NULL (act_id);
--> statement-breakpoint
ALTER TABLE unit_stage_progress ADD CONSTRAINT unit_stage_progress_sub_act_fk FOREIGN KEY (workspace_id, sub_act_id) REFERENCES public.object_sub_acts(workspace_id, id) ON DELETE SET NULL (sub_act_id);
--> statement-breakpoint
CREATE INDEX unit_stage_progress_ws_stage_status_idx ON unit_stage_progress (workspace_id, stage_id, status);
--> statement-breakpoint
CREATE INDEX unit_stage_progress_ws_brigade_idx ON unit_stage_progress (workspace_id, brigade_id) WHERE brigade_id IS NOT NULL;
--> statement-breakpoint
SELECT app_secure_tenant_table('public.unit_stage_progress'::regclass);
