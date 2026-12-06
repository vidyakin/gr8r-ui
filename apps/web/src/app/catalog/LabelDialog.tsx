import * as React from 'react';
import { Sliders } from 'lucide-react';
import { isEan13, renderCustomLabels, renderLabels, type LabelFormat } from '@erp/shared';
import { Button, Dialog, DialogContent, Input } from '@/components/ui';
import { useT } from '@/i18n';
import { withPrintCsp } from '@/lib/print-csp';
import { call, useWsId } from '../meta/data';
import { usePriceKinds, useResolvePrices } from '../pricing/data';
import { useLabelTemplates } from '../labels/data';
import { LabelEditorDialog } from '../labels/LabelEditorDialog';
import { useCatalogApi, type Product } from './data';
import { errorMessage } from '../data/api';

export function LabelDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const t = useT(); const ws = useWsId(); const api = useCatalogApi(); const kinds = usePriceKinds(); const resolve = useResolvePrices();
  const templates = useLabelTemplates('product');
  const [products, setProducts] = React.useState<Product[]>([]);
  const [counts, setCounts] = React.useState<Record<string, number>>(() => Object.fromEntries(ids.map(id => [id, 1])));
  const [format, setFormat] = React.useState<string>('58x40');
  const [startCell, setStartCell] = React.useState(1);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [kind, setKind] = React.useState(''); const [prices, setPrices] = React.useState<Record<string, string | null>>({});
  const [error, setError] = React.useState(''); const [busy, setBusy] = React.useState(false);
  const frame = React.useRef<HTMLIFrameElement>(null);

  React.useEffect(() => { let live = true; Promise.all(ids.map(id => call<Product>(ws, 'GET', `/products/${id}`))).then(rows => { if (live) setProducts(rows); }).catch(e => { if (live) setError(errorMessage(e)); }); return () => { live = false; }; }, [ws, ids.join('|')]);
  React.useEffect(() => { if (!kind || !ids.length) return; let live = true; resolve({ productIds: ids, priceKindId: kind }).then(r => { if (live) setPrices(r.prices); }).catch(e => { if (live) setError(errorMessage(e)); }); return () => { live = false; }; }, [kind, ws, ids.join('|')]);

  const activeTpl = format.startsWith('tpl:') ? (templates.data ?? []).find(x => x.id === format.slice(4)) ?? null : null;
  const needsBarcode = activeTpl ? activeTpl.config.elements.some(e => e.type === 'ean13') : true;
  const needsPrice = activeTpl ? activeTpl.config.elements.some(e => e.type === 'price') : true;

  const selected = products.filter(p => (counts[p.id] ?? 0) > 0);
  const valid = selected.length > 0
    && (!needsBarcode || selected.every(p => isEan13(p.barcode)))
    && (!needsPrice || (!!kind && selected.every(p => prices[p.id] != null)));

  const html = React.useMemo(() => {
    if (!valid) return '';
    if (activeTpl) {
      const expanded = selected.flatMap(p =>
        Array.from({ length: Math.min(1000, Math.max(0, Math.floor(counts[p.id] ?? 0))) }, () => ({
          name: p.name, sku: p.sku, barcode: p.barcode, price: prices[p.id] ?? '',
        })),
      );
      return withPrintCsp(renderCustomLabels(expanded, activeTpl.config, { title: activeTpl.name, startCell }));
    }
    return withPrintCsp(renderLabels(selected.map(p => ({
      name: p.name, sku: p.sku, barcode: p.barcode, price: prices[p.id]!, copies: counts[p.id]!,
    })), format as LabelFormat));
  }, [valid, activeTpl, selected, counts, prices, format, startCell]);

  const generate = async () => {
    setBusy(true);
    const result = await api<{ items: { id: string; barcode: string }[] }>('POST', '/products/generate-barcodes', { ids: products.filter(p => !p.barcode).map(p => p.id) });
    if (result) setProducts(rows => rows.map(p => ({ ...p, barcode: result.items.find(x => x.id === p.id)?.barcode ?? p.barcode })));
    setBusy(false);
  };

  return (
    <>
      <Dialog open onOpenChange={o => !o && onClose()}>
        <DialogContent size="lg" title={t('catalog.labels.title')} footer={<>
          <Button variant="ghost" onClick={() => setEditorOpen(true)}><Sliders size={13} /> {t('labels.openEditor')}</Button>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!valid} onClick={() => frame.current?.contentWindow?.print()}>{t('catalog.labels.print')}</Button>
        </>}>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <label>{t('catalog.labels.format')}{' '}
              <select value={format} onChange={e => setFormat(e.target.value)}>
                {(templates.data ?? []).length > 0 && (
                  <optgroup label={t('labels.templates')}>
                    {(templates.data ?? []).map(tpl => (
                      <option key={tpl.id} value={`tpl:${tpl.id}`}>
                        {tpl.name} ({tpl.config.widthMm}×{tpl.config.heightMm}{tpl.config.paper === 'a4' ? ' A4' : ' мм'})
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label={t('labels.builtinFormat')}>
                  <option value="58x40">58 × 40 mm</option>
                  <option value="43x25">43 × 25 mm</option>
                  <option value="a6">A6</option>
                  <option value="a4">A4</option>
                </optgroup>
              </select>
            </label>
            {activeTpl?.config.paper === 'a4' && (
              <label>{t('labels.startCell')}{' '}
                <Input type="number" min={1} max={(activeTpl.config.cols ?? 3) * (activeTpl.config.rows ?? 8)}
                  value={startCell} onChange={e => setStartCell(Math.max(1, Math.floor(Number(e.target.value) || 1)))} style={{ width: 70, display: 'inline-block' }} />
              </label>
            )}
            <label>{t('catalog.labels.priceKind')}{' '}
              <select value={kind} onChange={e => { setPrices({}); setKind(e.target.value); }}>
                <option value="">—</option>
                {(kinds.data ?? []).map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
              </select>
            </label>
            <Button size="sm" disabled={busy || !products.some(p => !p.barcode)} onClick={() => void generate()}>{t('catalog.labels.generate')}</Button>
          </div>
          {error && <p role="alert">{error}</p>}
          <p className="muted">{t('catalog.labels.hint')}</p>
          <div style={{ maxHeight: 180, overflow: 'auto' }}>
            {products.map(p => (
              <div key={p.id} className="row" style={{ gap: 8, marginBottom: 4 }}>
                <span style={{ flex: 1 }}>{p.name} {p.barcode && !isEan13(p.barcode) ? `(${t('catalog.labels.invalid')})` : ''}</span>
                <Input aria-label={`${t('catalog.labels.copies')} ${p.name}`} type="number" min={0} max={1000} value={counts[p.id] ?? 0}
                  onChange={e => setCounts(c => ({ ...c, [p.id]: Math.min(1000, Math.max(0, Math.floor(Number(e.target.value) || 0))) }))} style={{ width: 80 }} />
              </div>
            ))}
          </div>
          {html && <iframe ref={frame} title={t('catalog.labels.preview')} srcDoc={html} style={{ width: '100%', height: 280, border: '1px solid #ccc', background: 'white' }} />}
        </DialogContent>
      </Dialog>
      {editorOpen && (
        <LabelEditorDialog
          kind="product"
          initialTemplateId={activeTpl?.id ?? null}
          onClose={() => setEditorOpen(false)}
          onSaved={tpl => setFormat(`tpl:${tpl.id}`)}
        />
      )}
    </>
  );
}
