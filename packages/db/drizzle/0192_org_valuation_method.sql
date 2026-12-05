-- Метод оценки запасов организации (задача 1389).
-- NULL — организация берёт метод из настроек воркспейса (workspaces.settings.valuationMethod), там по умолчанию
-- скользящая средняя. FIFO и средняя за месяц пересчитываются детерминированно по хронологическим stock_moves:
-- отдельных таблиц партий не заводим, чтобы перепроведение задним числом и закрытие месяца считали одно и то же.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "valuation_method" text;--> statement-breakpoint
ALTER TABLE "organizations" DROP CONSTRAINT IF EXISTS "organizations_valuation_method_chk";--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_valuation_method_chk" CHECK ("valuation_method" IS NULL OR "valuation_method" IN ('moving_average', 'fifo', 'monthly_average'));
