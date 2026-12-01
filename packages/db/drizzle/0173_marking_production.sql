-- Выпуск продукции: коды в строках и номер ВСД (задача 1379, docs/plans/2026-11-07-marking.md, п. 9).
-- Идентификатор ВСД «Меркурия» вводится в строке выпуска молочной продукции и передаётся в ЧЗ при вводе в оборот.
ALTER TABLE document_lines ADD COLUMN vsd_uuid text;
--> statement-breakpoint
-- Коды строки выпуска: блок маркировки в документе и отчёт «Не введено в оборот» (агрегат по production_doc_id).
CREATE INDEX marking_codes_production_idx ON marking_codes (workspace_id, production_doc_id);