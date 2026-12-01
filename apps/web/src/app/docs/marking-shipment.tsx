/* Коды маркировки в документе реализации (задача 1382, docs/plans/2026-11-07-marking.md, п. 12).
   Поэкземплярный товар (молочка) подбирается кодом на единицу — как серийный номер: сканированием или из свободного
   остатка реестра. Объёмно-сортовой (косметика) кодов не требует: в УПД уходят GTIN и количество.
   Кнопка в шапке документа выгружает УПД XML формата ФНС 5.03 со сведениями о маркировке. */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileDown, ScanBarcode } from 'lucide-react';
import { Badge, Button, Dialog, DialogContent, IconButton, Textarea, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { API_BASE, apiFor, errorMessage, ok } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { useWsId } from '../meta/data';
import { docsKey, type DocDetail } from './data';
import { useMarkingCodes } from '../marking/data';

type ShipmentApi = ReturnType<typeof apiFor>['marking']['shipment'];
type JsonResult<T> = T extends (...args: never[]) => Promise<{ json(): Promise<infer Body> }> ? Body : never;
export type ShipmentMarking = JsonResult<ShipmentApi[':docId']['$get']>;
export type ShipmentMarkingLine = ShipmentMarking['lines'][number];

// Ключ живёт под docs: realtime по событию document помечает ['ws', ws, 'docs'] устаревшим и подбор перечитывается
const shipmentKey = (ws: string, docId: string) => docsKey(ws, 'marking-shipment', docId);

/** Состояние подбора кодов документа: строки, привязанные коды и свободный остаток по товару строки */
export function useMarkingShipment(docId: string | null, enabled = true) {
  const ws = useWsId();
  const ready = useModuleReady('marking');
  return useQuery({
    queryKey: shipmentKey(ws, docId ?? ''),
    enabled: ready && enabled && !!docId,
    queryFn: () => ok(apiFor(ws).marking.shipment[':docId'].$get({ param: { docId: docId! } })),
    placeholderData: prev => prev,
  });
}

/** Привязка кодов строки: сканированный список или подбор из реестра */
function useAttachShipmentCodes(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { lineId: string; codes?: string[]; pick?: true }) =>
      ok(apiFor(ws).marking.shipment[':docId'].attach.$post({ param: { docId }, json: body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: shipmentKey(ws, docId) });
      // свободные коды реестра показываются в диалоге: их привязка меняет фильтр «не отгружен»
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'marking'] });
      // событие document обновляет карточку документа в realtime; здесь — на случай, если сокет закрыт
      void qc.invalidateQueries({ queryKey: docsKey(ws, 'doc', docId) });
    },
  });
}

/** Кнопка строки: сколько кодов набрано из нужного количества (как у серийных номеров) */
export function MarkingCodesButton({ doc, line, lineId, name, editable }: {
  doc: DocDetail;
  line: ShipmentMarkingLine;
  lineId: string;
  name: string;
  editable: boolean;
}) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const needed = line.needed ?? 0;
  const okCount = needed > 0 && line.attached === needed;
  if (line.mode === 'volume') {
    return (
      <IconButton size="xs" label={t('marking.shipment.volume')} onClick={() => toast(t('marking.shipment.volume'))}>
        <span className="mono faint" style={{ fontSize: 10 }}>{t('marking.shipment.volumeBadge')}</span>
      </IconButton>
    );
  }
  return (
    <>
      <IconButton size="xs" label={t('marking.shipment.buttonTitle', { attached: line.attached, needed })} onClick={() => setOpen(true)}>
        <ScanBarcode size={13} style={{ color: okCount ? 'var(--green)' : 'var(--amber)' }} />
      </IconButton>
      {open && (
        <MarkingCodesDialog doc={doc} line={line} lineId={lineId} name={name} editable={editable} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function MarkingCodesDialog({ doc, line, lineId, name, editable, onClose }: {
  doc: DocDetail;
  line: ShipmentMarkingLine;
  lineId: string;
  name: string;
  editable: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const attach = useAttachShipmentCodes(doc.id);
  const needed = line.needed ?? 0;
  const [text, setText] = React.useState(line.codes.map(code => code.shortCode).join('\n'));
  const entered = [...new Set(text.split('\n').map(value => value.trim()).filter(Boolean))];
  // Свободные коды этого товара в обороте: подсказка для сканирования (клик добавляет код)
  const stock = useMarkingCodes({ productId: line.productId, status: 'introduced', limit: 100, offset: 0 });
  const free = (stock.data?.items ?? []).filter(code => !code.shipmentDocId).map(code => code.shortCode);
  const add = (code: string) => {
    if (entered.includes(code)) return;
    setText(entered.concat(code).join('\n'));
  };
  const run = (body: { lineId: string; codes?: string[]; pick?: true }, done: string) => {
    attach.mutate(body, {
      onSuccess: () => {
        toast(done);
        onClose();
      },
      onError: error => toast.error(errorMessage(error)),
    });
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        title={t('marking.shipment.title', { name })}
        description={editable ? t('marking.shipment.hint') : t('marking.shipment.posted')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>
            {editable && (
              <>
                <Button disabled={attach.isPending} onClick={() => run({ lineId, pick: true }, t('marking.shipment.picked'))}>
                  {t('marking.shipment.pick')}
                </Button>
                <Button variant="primary" disabled={attach.isPending} onClick={() => run({ lineId, codes: entered }, t('marking.shipment.saved'))}>
                  {t('marking.shipment.save')}
                </Button>
              </>
            )}
          </>
        }
      >
        {editable ? (
          <>
            <Textarea
              aria-label={t('marking.shipment.buttonTitle', { attached: line.attached, needed })}
              rows={8}
              className="mono"
              value={text}
              placeholder={t('marking.shipment.placeholder')}
              onChange={e => setText(e.target.value)}
            />
            <p className="faint" style={{ margin: '6px 0' }} data-testid="marking-counter">
              {t('marking.shipment.counter', { entered: entered.length, needed })}
            </p>
            {free.length > 0 ? (
              <div>
                <p className="faint" style={{ margin: '6px 0' }}>{t('marking.shipment.available')} · {t('marking.shipment.availableHint')}</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 140, overflow: 'auto' }}>
                  {free.map(code => (
                    <button key={code} type="button" className="chip mono" onClick={() => add(code)}>{code}</button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="faint" style={{ margin: '6px 0' }}>{t('marking.shipment.noneAvailable')}</p>
            )}
          </>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {line.codes.map(code => (
              <li key={code.id}>
                <span className="mono">{code.shortCode}</span> <Badge tone="gray">{t(`marking.status.${code.status}`)}</Badge>
              </li>
            ))}
            {!line.codes.length && <li className="faint">{t('marking.shipment.noCodes')}</li>}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Скачивание УПД XML: файл в кодировке windows-1251, имя берётся из Content-Disposition (оно же ИдФайл) */
async function downloadUpd(ws: string, docId: string) {
  const res = await fetch(`${API_BASE()}/marking/shipment/${docId}/upd-xml`, { credentials: 'include', headers: { 'X-Workspace-Id': ws } });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    throw new Error(body?.error?.message ?? res.statusText);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = res.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'upd.xml';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Кнопка шапки документа: УПД (XML) со сведениями о маркировке для оператора ЭДО клиента */
export function UpdXmlButton({ doc, ready }: { doc: DocDetail; ready: boolean }) {
  const t = useT();
  const ws = useWsId();
  const [busy, setBusy] = React.useState(false);
  const posted = doc.status === 'posted';
  return (
    <Button
      disabled={!posted || busy}
      title={!posted ? t('marking.shipment.updDraft') : ready ? t('marking.shipment.updHint') : t('marking.shipment.notReady')}
      onClick={() => {
        void (async () => {
          setBusy(true);
          try {
            await downloadUpd(ws, doc.id);
            toast(t('marking.shipment.updDownloaded'));
          } catch (error) {
            toast.error(errorMessage(error));
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <FileDown size={14} />
      {t('marking.shipment.upd')}
    </Button>
  );
}

/** Строки документа, у которых есть подбор кодов: lineId → состояние */
export function shipmentLinesById(view?: ShipmentMarking): Map<string, ShipmentMarkingLine> {
  return new Map((view?.lines ?? []).map(line => [line.lineId, line]));
}
