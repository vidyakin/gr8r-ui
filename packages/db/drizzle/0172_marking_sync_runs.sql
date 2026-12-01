-- Журнал ночной синхронизации статусов кодов с ГИС МТ (задача 1380, docs/plans/2026-11-07-marking.md, п. 11).
-- Строка создаётся в статусе running и закрывается итогом: ok, token_expired или error.
CREATE TABLE marking_sync_runs (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
    workspace_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    trigger text NOT NULL,
    status text DEFAULT 'running' NOT NULL,
    checked_count integer DEFAULT 0 NOT NULL,
    updated_count integer DEFAULT 0 NOT NULL,
    transferred_count integer DEFAULT 0 NOT NULL,
    retired_count integer DEFAULT 0 NOT NULL,
    error_message text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT marking_sync_runs_ws_id_uq UNIQUE(workspace_id,id),
    CONSTRAINT marking_sync_runs_trigger_chk CHECK (marking_sync_runs.trigger in ('nightly','manual')),
    CONSTRAINT marking_sync_runs_status_chk CHECK (marking_sync_runs.status in ('running','ok','token_expired','error'))
);
--> statement-breakpoint
ALTER TABLE marking_sync_runs ADD CONSTRAINT marking_sync_runs_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE marking_sync_runs ADD CONSTRAINT marking_sync_runs_org_fk FOREIGN KEY (workspace_id, organization_id) REFERENCES public.organizations(workspace_id, id) ON DELETE cascade;
--> statement-breakpoint
-- Один незакрытый проход на организацию: параллельный запуск (воркер и ручная кнопка) не начнётся дважды
CREATE UNIQUE INDEX marking_sync_runs_running_uq ON marking_sync_runs (workspace_id, organization_id) WHERE status = 'running';
--> statement-breakpoint
CREATE INDEX marking_sync_runs_org_started_idx ON marking_sync_runs (workspace_id, organization_id, started_at);
--> statement-breakpoint
SELECT app_secure_tenant_table('public.marking_sync_runs'::regclass);
