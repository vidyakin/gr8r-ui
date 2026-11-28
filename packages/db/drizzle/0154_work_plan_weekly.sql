-- Поддержка недельного планирования работ, материалов и техники: период plan_date..plan_end_date.
ALTER TABLE "object_daily_plans" ADD COLUMN "plan_end_date" date;--> statement-breakpoint
UPDATE "object_daily_plans" SET "plan_end_date" = "plan_date" WHERE "plan_end_date" IS NULL;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ALTER COLUMN "plan_end_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "object_daily_plans" ADD CONSTRAINT "object_daily_plans_period_chk" CHECK ("plan_end_date" >= "plan_date");--> statement-breakpoint
CREATE INDEX "object_daily_plans_obj_period_idx" ON "object_daily_plans" USING btree ("workspace_id","object_id","plan_date","plan_end_date");
