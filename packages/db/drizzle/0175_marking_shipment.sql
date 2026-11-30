-- Подбор кодов маркировки в реализации (задача 1382, docs/plans/2026-11-07-marking.md, п. 12).
-- Код привязывается к документу отгрузки и его строке, как серийный номер: подбор идёт в черновике, проведение проверяет
-- полноту, отмена проведения привязку освобождает. Статус кода не меняется — переход к покупателю виден ночной
-- синхронизацией (transferred).
ALTER TABLE marking_codes
    ADD COLUMN shipment_doc_id uuid,
    ADD COLUMN shipment_line_id uuid;
--> statement-breakpoint
-- ON DELETE SET NULL со списком колонок: удаление документа гасит только ссылку, workspace_id (NOT NULL) остаётся
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_shipment_doc_fk FOREIGN KEY (workspace_id, shipment_doc_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (shipment_doc_id);
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_shipment_line_fk FOREIGN KEY (workspace_id, shipment_line_id) REFERENCES public.document_lines(workspace_id, id) ON DELETE SET NULL (shipment_line_id);
--> statement-breakpoint
-- Вся привязка читается по документу: индекс по (workspace_id, shipment_doc_id)
CREATE INDEX marking_codes_shipment_idx ON marking_codes (workspace_id, shipment_doc_id);