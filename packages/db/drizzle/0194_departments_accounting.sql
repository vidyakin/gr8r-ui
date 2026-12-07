-- Управленческая ось: подразделения и филиалы (ЦФО) в учёте, документах, складах, кассах, участках и ДДС.
ALTER TABLE "departments"
  ADD COLUMN IF NOT EXISTS "code" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "is_branch" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "default_organization_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'departments_default_org_fk') THEN
    ALTER TABLE "departments"
      ADD CONSTRAINT "departments_default_org_fk"
      FOREIGN KEY ("workspace_id", "default_organization_id")
      REFERENCES "organizations"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "warehouses" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'warehouses_department_fk') THEN
    ALTER TABLE "warehouses"
      ADD CONSTRAINT "warehouses_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "warehouses_department_idx" ON "warehouses" ("workspace_id", "department_id");
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_department_fk') THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_department_idx" ON "documents" ("workspace_id", "department_id");
--> statement-breakpoint
ALTER TABLE "cash_registers" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cash_registers_department_fk') THEN
    ALTER TABLE "cash_registers"
      ADD CONSTRAINT "cash_registers_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "payment_lines" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_lines_department_fk') THEN
    ALTER TABLE "payment_lines"
      ADD CONSTRAINT "payment_lines_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_lines_department_idx" ON "payment_lines" ("workspace_id", "department_id");
--> statement-breakpoint
ALTER TABLE "cash_moves" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cash_moves_department_fk') THEN
    ALTER TABLE "cash_moves"
      ADD CONSTRAINT "cash_moves_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cash_moves_department_idx" ON "cash_moves" ("workspace_id", "department_id", "date");
--> statement-breakpoint
ALTER TABLE "work_centers" ADD COLUMN IF NOT EXISTS "department_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_centers_department_fk') THEN
    ALTER TABLE "work_centers"
      ADD CONSTRAINT "work_centers_department_fk"
      FOREIGN KEY ("workspace_id", "department_id")
      REFERENCES "departments"("workspace_id", "id") ON DELETE SET NULL;
  END IF;
END $$;
