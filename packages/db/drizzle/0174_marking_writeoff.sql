-- Вывод из оборота при списании и браке ОТК (задача 1381, docs/plans/2026-11-07-marking.md, п. 10).
-- Причина вывода из оборота хранится в документе списания: она входит в тело документа ЧЗ и остаётся видимой
-- после отправки (реестр документов ЧЗ показывает номер списания и его основание).
ALTER TABLE documents ADD COLUMN marking_retire_reason text;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_marking_retire_reason_chk
    CHECK (documents.marking_retire_reason is null or documents.marking_retire_reason in ('defect','spoilage','samples','own_needs','loss'));
--> statement-breakpoint
-- Привязка кода к списанию: заполняется подбором/сканированием до отправки в ЧЗ, откатывается отменой проведения.
-- Составной внешний ключ не даёт сослаться на документ другого арендатора; удаление документа снимает привязку.
ALTER TABLE marking_codes ADD COLUMN retire_doc_id uuid;
--> statement-breakpoint
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_retire_doc_fk
    FOREIGN KEY (workspace_id, retire_doc_id) REFERENCES public.documents(workspace_id, id) ON DELETE SET NULL (retire_doc_id);
--> statement-breakpoint
CREATE INDEX marking_codes_retire_doc_idx ON marking_codes (workspace_id, retire_doc_id);
--> statement-breakpoint
-- Один документ вывода из оборота на списание и товарную группу: ЧЗ принимает документы отдельно по каждой группе,
-- а повторная подготовка того же списания обновляет ту же строку, а не плодит дубли.
CREATE UNIQUE INDEX marking_documents_source_group_uq ON marking_documents (workspace_id, source_doc_id, doc_type, marking_group)
    WHERE marking_documents.source_doc_id is not null;
