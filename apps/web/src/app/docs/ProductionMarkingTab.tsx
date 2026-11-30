/* Блок маркировки в документе выпуска (задача 1379, docs/plans/2026-11-07-marking.md, п. 9).
   У каждой маркируемой строки — коды по количеству (автоподбор из напечатанных, сканер, файл с линии) и номер ВСД
   «Меркурия» для молочки. Проведение выпуска не ждёт ЧЗ: отчёт о нанесении и ввод в оборот отправляются кнопкой,
   статусы документов ЧЗ и ошибки по кодам видны здесь же, пока коды не стали `introduced`. */
import * as React from 'react';
import { FileUp, RefreshCw, Send, Tags } from 'lucide-react';
import { Alert, Badge, Button, EmptyState, Field, Input, Skeleton, Textarea, toast } from '@/components/ui';
import { useT, type TKey } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { CadesBrowserSigner, FakeBrowserSigner } from '@/lib/cades-signer';
import { errorMessage } from '../data/api';
import {
  useAttachProductionCodes, usePollMarkingDocument, usePrepareProductionMarking, useProductionMarking, useSendProductionMarking,
  type ProductionMarkingDocument, type ProductionMarkingLine, type ProductionMarkingPrepared,
} from '../marking/data';

/** Коды проблемные из API → ключи перевода: сервер присылает и текст, но интерфейс говорит на языке пользователя */
const PROBLEM_KEYS: Record<string, TKey> = {
  marking_codes_missing: 'marking.production.problem.marking_codes_missing',
  marking_codes_extra: 'marking.production.problem.marking_codes_extra',
  marking_vsd_required: 'marking.production.problem.marking_vsd_required',
  marking_batch_dates_required: 'marking.production.problem.marking_batch_dates_required',
  marking_code_rejected: 'marking.production.problem.marking_code_rejected',
  marking_gtin_required: 'marking.production.problem.marking_gtin_required',
};

const CODE_STATUS_TONE: Record<string, 'gray' | 'accent' | 'green' | 'amber' | 'red'> = {
  received: 'gray', printed: 'accent', applied: 'amber', introduced: 'green', transferred: 'accent', retired: 'gray', rejected: 'red',
};

const DOC_STATUS_TONE: Record<string, 'gray' | 'accent' | 'green' | 'amber' | 'red'> = {
  draft: 'gray', sent: 'amber', processing: 'accent', accepted: 'green', rejected: 'red',
};

/** Коды из файла линии: по одному в строке, либо через запятую/точку с запятой (выгрузка принтера этикеток) */
function parseCodeFile(text: string): string[] {
  return text.split(/[\s,;]+/).map(value => value.trim()).filter(Boolean);
}

export function ProductionMarkingTab({ docId }: { docId: string }) {
  const tr = useT();
  const state = useProductionMarking(docId);
  const attach = useAttachProductionCodes(docId);
  const prepare = usePrepareProductionMarking(docId);
  const send = useSendProductionMarking(docId);
  const poll = usePollMarkingDocument();
  const [codes, setCodes] = React.useState<Record<string, string>>({});
  const [vsd, setVsd] = React.useState<Record<string, string>>({});
  const [prepared, setPrepared] = React.useState<ProductionMarkingPrepared[]>([]);
  const fileInput = React.useRef<HTMLInputElement | null>(null);
  const uploadFor = React.useRef<string | null>(null);

  if (state.isError) return <Alert tone="danger">{errorMessage(state.error)}</Alert>;
  if (state.isPending || !state.data) return <Skeleton w="100%" h={140} />;
  const data = state.data;

  if (!data.lines.length) {
    return (
      <EmptyState icon={<Tags size={20} />} title={tr('marking.production.empty')}>
        {tr('marking.production.emptyHint')}
      </EmptyState>
    );
  }

  const runAttach = async (body: Parameters<typeof attach.mutateAsync>[0]) => {
    try {
      await attach.mutateAsync(body);
      toast(tr('marking.production.attached'));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const saveVsd = (line: ProductionMarkingLine) => runAttach({ lines: [{ lineId: line.lineId, vsdUuid: (vsd[line.lineId] ?? line.vsdUuid ?? '').trim() || null }] });
  const applyPasted = (line: ProductionMarkingLine) => {
    const list = parseCodeFile(codes[line.lineId] ?? '');
    if (!list.length) return;
    void runAttach({ lines: [{ lineId: line.lineId, codes: list }] });
  };
  const pickFile = (line: ProductionMarkingLine) => {
    uploadFor.current = line.lineId;
    fileInput.current?.click();
  };
  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const lineId = uploadFor.current;
    event.target.value = '';
    if (!file || !lineId) return;
    if (file.size > 5_000_000) {
      toast.error(tr('marking.production.fileTooLarge'));
      return;
    }
    const list = parseCodeFile(await file.text());
    if (!list.length) {
      toast.error(tr('marking.production.fileEmpty'));
      return;
    }
    void runAttach({ lines: [{ lineId, codes: list }] });
  };

  const build = async () => {
    try {
      const result = await prepare.mutateAsync();
      setPrepared(result.documents);
      toast(tr('marking.production.prepared'));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  /** Подпись строит браузер: тестовый контур — демо-подписант, промышленный — КриптоПро с сертификатом пользователя */
  const signAndSend = async (document: ProductionMarkingPrepared) => {
    try {
      const signer = document.simulated ? new FakeBrowserSigner('sandbox', true) : new CadesBrowserSigner();
      const certificates = await signer.listCertificates();
      if (!certificates.length) {
        toast.error(tr('marking.noCertificates'));
        return;
      }
      const signature = await signer.signDetached(document.dataBase64, certificates[0]!.id);
      await send.mutateAsync({ documentId: document.documentId, signature });
      setPrepared(current => current.filter(item => item.documentId !== document.documentId));
      toast(tr('marking.production.sent'));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const utilisation = [...data.documents].reverse().find(document => document.docType === 'utilisation');
  const introduction = [...data.documents].reverse().find(document => document.docType === 'introduce');
  const canRetryIntroduction = !!utilisation && utilisation.status === 'accepted' &&
    (!introduction || introduction.status === 'draft' || introduction.status === 'rejected');
  const retryIntroduction = async () => {
    if (!utilisation) return;
    try {
      await send.mutateAsync({ documentId: utilisation.id });
      toast(tr('marking.production.introductionRetried'));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <section className="stack" style={{ gap: 12 }} aria-label={tr('marking.production.tab')}>
      <p className="faint" style={{ fontSize: 12 }}>{tr('marking.production.lead')}</p>

      {data.problems.length > 0 && (
        <Alert tone="warn" title={tr('marking.production.problems')}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {data.problems.map((problem, index) => {
              const line = data.lines.find(item => item.lineId === problem.lineId);
              return <li key={`${problem.lineId ?? 'doc'}-${problem.code}-${index}`}>
                {line ? `${line.productName}: ` : ''}{tr(PROBLEM_KEYS[problem.code] ?? PROBLEM_KEYS.marking_codes_missing!)}
              </li>;
            })}
          </ul>
        </Alert>
      )}

      <input ref={fileInput} type="file" accept=".txt,.csv,text/plain,text/csv" hidden onChange={onFile} />

      {data.lines.map(line => (
        <article key={line.lineId} className="panel" style={{ padding: 12 }}>
          <div className="flex flex-wrap items-center gap-2">
            <strong>{line.productName}</strong>
            <Badge tone="gray">{line.sku}</Badge>
            <Badge>{tr(`marking.groups.${line.markingGroup}`)}</Badge>
            {line.gtin && <Badge tone="gray">GTIN {line.gtin}</Badge>}
            <span className="faint" style={{ fontSize: 12 }}>
              {tr('marking.production.counter', { attached: fmtNumber(line.attachedCodes), expected: fmtNumber(line.expectedCodes) })}
            </span>
            {line.introducedCodes > 0 && <Badge tone="green">{tr('marking.production.introducedCount', { count: fmtNumber(line.introducedCodes) })}</Badge>}
          </div>

          <div className="flex flex-wrap items-end gap-2" style={{ marginTop: 8 }}>
            <Button size="sm" variant="secondary" disabled={!data.editable || line.attachedCodes >= line.expectedCodes || attach.isPending}
              onClick={() => void runAttach({ lines: [{ lineId: line.lineId, auto: true }] })}>
              <Tags size={14} /> {tr('marking.production.auto')}
            </Button>
            <Button size="sm" variant="secondary" disabled={!data.editable || attach.isPending} onClick={() => pickFile(line)}>
              <FileUp size={14} /> {tr('marking.production.upload')}
            </Button>
          </div>

          {data.editable && (
            <div style={{ marginTop: 8 }}>
              <Field label={tr('marking.production.pasteLabel')} hint={tr('marking.production.pasteHint')}>
                {ids => <Textarea {...ids} rows={2} value={codes[line.lineId] ?? ''} onChange={event => setCodes(current => ({ ...current, [line.lineId]: event.target.value }))}
                  placeholder={tr('marking.production.pastePlaceholder')} spellCheck={false} />}
              </Field>
              <Button size="sm" style={{ marginTop: 6 }} disabled={attach.isPending || !(codes[line.lineId] ?? '').trim()}
                onClick={() => applyPasted(line)}>
                {tr('marking.production.apply')}
              </Button>
            </div>
          )}

          {line.requiresVsd && (
            <div className="flex flex-wrap items-end gap-2" style={{ marginTop: 8 }}>
              <Field label={tr('marking.production.vsd')} hint={tr('marking.production.vsdHint')}>
                {ids => <Input {...ids} value={vsd[line.lineId] ?? line.vsdUuid ?? ''} maxLength={128}
                  placeholder={tr('marking.production.vsdPlaceholder')} spellCheck={false}
                  onChange={event => setVsd(current => ({ ...current, [line.lineId]: event.target.value }))} />}
              </Field>
              <Button size="sm" variant="secondary" disabled={!data.editable || attach.isPending} onClick={() => saveVsd(line)}>
                {tr('common.save')}
              </Button>
            </div>
          )}

          {line.requiresBatch && (
            <p className="faint" style={{ fontSize: 12, marginTop: 6 }}>
              {line.batchProducedAt && line.batchExpiresAt
                ? tr('marking.production.batch', { number: line.batchNumber ?? '—', producedAt: line.batchProducedAt, expiresAt: line.batchExpiresAt })
                : tr('marking.production.batchMissing')}
            </p>
          )}

          <div className="flex flex-wrap gap-1" style={{ marginTop: 8 }}>
            {line.codes.length === 0 && <span className="faint">{tr('marking.production.noCodes')}</span>}
            {line.codes.map(code => (
              <Badge key={code.id} tone={CODE_STATUS_TONE[code.status] ?? 'gray'} title={code.lastError ?? code.shortCode}>
                {code.shortCode} · {tr(`marking.status.${code.status}`)}
              </Badge>
            ))}
          </div>
          {line.codes.some(code => code.lastError) && (
            <Alert tone="danger">
              {line.codes.filter(code => code.lastError).map(code => <div key={code.id}>{code.shortCode}: {code.lastError}</div>)}
            </Alert>
          )}
        </article>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!data.editable || !data.ready || prepare.isPending} onClick={() => void build()}>
          <Send size={14} /> {tr('marking.production.prepare')}
        </Button>
        {canRetryIntroduction && (
          <Button variant="secondary" disabled={send.isPending} onClick={() => void retryIntroduction()}>
            <RefreshCw size={14} /> {tr('marking.production.retryIntroduction')}
          </Button>
        )}
        {!data.editable && <span className="faint" style={{ fontSize: 12 }}>{tr('marking.production.sentLock')}</span>}
      </div>

      {prepared.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          {prepared.map(document => (
            <Alert key={document.documentId} tone="info" title={tr('marking.production.signTitle', { group: tr(`marking.groups.${document.markingGroup}`) })}
              action={<Button size="sm" disabled={send.isPending} onClick={() => void signAndSend(document)}>{tr('marking.production.signAndSend')}</Button>}>
              {tr('marking.production.signHint')}
            </Alert>
          ))}
        </div>
      )}

      {data.documents.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h4 style={{ margin: 0 }}>{tr('marking.production.documents')}</h4>
          {data.documents.map(document => (
            <DocumentRow key={document.id} document={document} polling={poll.isPending}
              onPoll={async () => {
                try {
                  await poll.mutateAsync(document.id);
                  toast(tr('marking.production.polled'));
                } catch (error) {
                  toast.error(errorMessage(error));
                }
              }} />
          ))}
        </div>
      )}
    </section>
  );
}

function DocumentRow({ document, polling, onPoll }: { document: ProductionMarkingDocument; polling: boolean; onPoll: () => void }) {
  const tr = useT();
  const inFlight = document.status === 'sent' || document.status === 'processing';
  return (
    <div className="flex flex-wrap items-center gap-2" style={{ fontSize: 12 }}>
      <Badge tone="gray">{tr(`marking.docTypes.${document.docType}`)}</Badge>
      <Badge tone={DOC_STATUS_TONE[document.status] ?? 'gray'} dot>{tr(`marking.docStatus.${document.status}`)}</Badge>
      <span className="faint">{tr('marking.production.docCodes', { count: fmtNumber(document.codesCount) })}</span>
      {document.externalDocId && <span className="faint">ID {document.externalDocId}</span>}
      {document.errorMessage && <span className="neg">{document.errorMessage}</span>}
      {inFlight && <Button size="sm" variant="ghost" disabled={polling} onClick={onPoll}><RefreshCw size={13} /> {tr('marking.production.poll')}</Button>}
    </div>
  );
}
