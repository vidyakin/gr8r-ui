-- Индивидуальное переопределение распределения прибыли на документе (приоритет 1 над profit_split_rules).
ALTER TABLE documents ADD COLUMN IF NOT EXISTS profit_split_override jsonb;
--> statement-breakpoint
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_profit_split_override_chk;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_profit_split_override_chk CHECK (
  profit_split_override IS NULL OR (
    (profit_split_override->>'managerPct')::numeric BETWEEN 0 AND 100
    AND (profit_split_override->>'executorsPct')::numeric BETWEEN 0 AND 100
    AND (profit_split_override->>'managerPct')::numeric + (profit_split_override->>'executorsPct')::numeric <= 100
    AND profit_split_override->>'poolSplitMode' IN ('equal', 'proportional')
  )
);
