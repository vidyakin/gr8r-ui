CREATE TABLE "position_field_permissions" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "position_id" uuid NOT NULL,
  "field_key" text NOT NULL,
  "can_read" boolean NOT NULL,
  "can_write" boolean NOT NULL,
  PRIMARY KEY ("position_id", "field_key"),
  CONSTRAINT "position_field_permissions_position_fk" FOREIGN KEY ("workspace_id", "position_id")
    REFERENCES "positions" ("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "position_field_permissions_restricted_chk" CHECK (NOT ("can_read" AND "can_write"))
);--> statement-breakpoint
SELECT app_secure_tenant_table('public.position_field_permissions'::regclass);--> statement-breakpoint
CREATE TRIGGER position_field_permissions_access_changed
  AFTER INSERT OR UPDATE OR DELETE ON position_field_permissions
  FOR EACH ROW EXECUTE FUNCTION app_notify_access_changed();
