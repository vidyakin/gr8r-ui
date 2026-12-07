-- Юридическая ось: обособленные подразделения (филиалы) в organizations, префикс нумерации и ОКТМО.
ALTER TABLE "organizations"
  ADD COLUMN IF NOT EXISTS "parent_organization_id" uuid,
  ADD COLUMN IF NOT EXISTS "doc_prefix" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "oktmo" text NOT NULL DEFAULT '';
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organizations_parent_fk') THEN
    ALTER TABLE "organizations"
      ADD CONSTRAINT "organizations_parent_fk"
      FOREIGN KEY ("workspace_id", "parent_organization_id")
      REFERENCES "organizations"("workspace_id", "id") ON DELETE RESTRICT;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organizations_parent_self_chk') THEN
    ALTER TABLE "organizations"
      ADD CONSTRAINT "organizations_parent_self_chk"
      CHECK ("parent_organization_id" IS NULL OR "parent_organization_id" <> "id");
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organizations_parent_idx" ON "organizations" ("workspace_id", "parent_organization_id");
