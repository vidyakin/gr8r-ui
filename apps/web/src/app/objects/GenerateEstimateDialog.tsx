/* Диалог автогенерации сметы корпуса из реестра квартир и пакетов отделки (задача 1536). */
import * as React from 'react';
import { Calculator } from 'lucide-react';
import { Button, Dialog, DialogContent, Field, Select, toast } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useFinishPackages, useGenerateEstimateApi, type GeneratedEstimatePreview } from './templates-data';

interface Props {
  objectId: string;
  objectName: string;
  onGenerated: (estimateId: string) => void;
  onClose: () => void;
}

export function GenerateEstimateDialog({ objectId, objectName, onGenerated, onClose }: Props) {
  const tt = useT();
  const packages = useFinishPackages();
  const api = useGenerateEstimateApi(objectId);
  const [defaultPkg, setDefaultPkg] = React.useState('');
  const [preview, setPreview] = React.useState<GeneratedEstimatePreview | null>(null);
  const [busy, setBusy] = React.useState(false);

  const calc = async (pkgId: string) => {
    setBusy(true);
    try {
      setPreview(await api.preview({ defaultPackageId: pkgId || null }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  React.useEffect(() => {
    void calc('');
  }, [objectId]);

  const apply = async () => {
    setBusy(true);
    try {
      const res = await api.generate({ defaultPackageId: defaultPkg || null, estimateName: objectName });
      toast.success(tt('objects.dev.genDone', { sections: res.sectionCount, items: res.itemCount }));
      onGenerated(res.estimateId);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={tt('objects.dev.genTitle')}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{tt('common.cancel')}</Button>
            <Button variant="primary" disabled={busy || !preview?.sections.length} onClick={() => void apply()}>
              <Calculator size={14} />
              {tt('objects.dev.genApply')}
            </Button>
          </>
        }
      >
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
            <Field label={tt('objects.dev.genDefaultPkg')}>
              {p => (
                <Select
                  {...p}
                  value={defaultPkg}
                  onValueChange={v => {
                    setDefaultPkg(v);
                    void calc(v);
                  }}
                  options={[{ value: '', label: tt('objects.field.none') }, ...(packages.data ?? []).map(x => ({ value: x.id, label: `${x.code} · ${x.name}` }))]}
                />
              )}
            </Field>
            <Button variant="secondary" disabled={busy} onClick={() => void calc(defaultPkg)}>
              {tt('objects.dev.genCalc')}
            </Button>
          </div>

          {preview && (
            <>
              <div className="row" style={{ gap: 16, fontSize: 13, flexWrap: 'wrap' }}>
                <span>{tt('objects.dev.genUnitsInfo', { withPkg: preview.unitsWithPackage, total: preview.unitCount })}</span>
                <span>{tt('objects.dev.genRevenue')}: <strong>{fmtAmount(preview.totals.revenue)}</strong></span>
                {preview.totals.cost != null && (
                  <span>{tt('objects.dev.genCost')}: <strong>{fmtAmount(preview.totals.cost)}</strong></span>
                )}
              </div>
              {!preview.sections.length ? (
                <p className="faint" style={{ fontSize: 13 }}>{tt('objects.dev.genNoUnits')}</p>
              ) : (
                <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  <table className="dtbl" style={{ fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th>{tt('objects.field.name')}</th>
                        <th className="num">{tt('objects.dev.normQty')}</th>
                        <th className="num">{tt('objects.dev.priceCol')}</th>
                        <th className="num">{tt('objects.documents.amount')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sections.map((sec, si) => (
                        <React.Fragment key={si}>
                          <tr style={{ background: 'var(--bg-subtle)', fontWeight: 600 }}>
                            <td colSpan={4}>{sec.name}</td>
                          </tr>
                          {sec.items.map((it, ii) => (
                            <tr key={ii}>
                              <td>{it.name}</td>
                              <td className="num">{it.qty}</td>
                              <td className="num">{fmtAmount(it.price)}</td>
                              <td className="num">{fmtAmount(it.amount)}</td>
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
