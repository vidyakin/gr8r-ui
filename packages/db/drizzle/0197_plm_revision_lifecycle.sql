-- Жизненный цикл ревизий спецификации (PLM ECN): статус ревизии, номер и примечание извещения об изменении.
-- По умолчанию revision_status = 'approved', чтобы существующие спецификации и режим без PLM не менялись.
ALTER TABLE manufactured_items
  ADD COLUMN revision_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN ecn_number text NOT NULL DEFAULT '',
  ADD COLUMN ecn_note text NOT NULL DEFAULT '',
  ADD CONSTRAINT manufactured_items_revision_status_chk CHECK (revision_status IN ('draft', 'review', 'approved', 'archived'));--> statement-breakpoint
