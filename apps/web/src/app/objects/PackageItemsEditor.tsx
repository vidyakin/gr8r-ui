/* Редактор нормативных строк пакета отделки (модуль development, задача 1536). */
import * as React from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { FINISH_CALC_BASES, FINISH_ITEM_KINDS, type FinishCalcBasis, type FinishItemKind } from '@erp/shared';
import { Button, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useFinishPackage, type FinishPackageItem, type FinishStage } from './templates-data';

interface Props {
  packageId: string;
  stages: FinishStage[];
  canWrite: boolean;
  onSave: (id: string, items: FinishPackageItem[]) => Promise<unknown>;
}

const emptyItem = (sortOrder: number): FinishPackageItem => ({
  stageId: null,
  sortOrder,
  kind: 'work',
  name: '',
  productId: null,
  unitCode: '796',
  calcBasis: 'per_total_m2',
  normQty: '1',
  wastePct: '0',
  price: '0',
  costPrice: '0',
  laborHours: '0',
  note: '',
});

const KIND_LABEL: Record<FinishItemKind, 'objects.dev.kindWork' | 'objects.dev.kindMaterial' | 'objects.dev.kindSubcontract' | 'objects.dev.kindOther'> = {
  work: 'objects.dev.kindWork',
  material: 'objects.dev.kindMaterial',
  subcontract: 'objects.dev.kindSubcontract',
  other: 'objects.dev.kindOther',
};

export function PackageItemsEditor({ packageId, stages, canWrite, onSave }: Props) {
  const tt = useT();
  const detail = useFinishPackage(packageId);
  const [rows, setRows] = React.useState<FinishPackageItem[]>([]);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (detail.data) setRows(detail.data.items);
  }, [detail.data]);

  const setCell = <K extends keyof FinishPackageItem>(idx: number, k: K, v: FinishPackageItem[K]) =>
    setRows(prev => prev.map((r, i) => (i === idx ? { ...r, [k]: v } : r)));

  const save = async () => {
    setBusy(true);
    try {
      await onSave(
        packageId,
        rows.filter(r => r.name.trim()).map((r, i) => ({ ...r, sortOrder: i })),
      );
      toast.success(tt('objects.common.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (detail.isPending) return <div className="faint">{tt('objects.common.loading')}</div>;

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong style={{ fontSize: 14 }}>
          {tt('objects.dev.pkgItemsTitle')}: {detail.data?.name}
        </strong>
        {canWrite && (
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => setRows(prev => [...prev, emptyItem(prev.length)])}>
              <Plus size={14} />
              {tt('objects.dev.pkgAddItem')}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()}>
              <Save size={14} />
              {tt('objects.dev.pkgSaveItems')}
            </Button>
          </div>
        )}
      </div>

      <div className="table-wrap">
        <table className="dtbl" style={{ fontSize: 12 }}>
          <thead>
            <tr>
              <th>{tt('objects.dev.stageName')}</th>
              <th>{tt('objects.dev.unitKind')}</th>
              <th>{tt('objects.field.name')}</th>
              <th>{tt('objects.dev.calcBasis')}</th>
              <th style={{ width: 80 }}>{tt('objects.dev.normQty')}</th>
              <th style={{ width: 70 }}>{tt('objects.dev.wastePct')}</th>
              <th style={{ width: 95 }}>{tt('objects.dev.priceCol')}</th>
              <th style={{ width: 95 }}>{tt('objects.dev.costCol')}</th>
              {canWrite && <th style={{ width: 36 }} />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={idx}>
                <td>
                  <Select
                    disabled={!canWrite}
                    value={r.stageId ?? ''}
                    onValueChange={v => setCell(idx, 'stageId', v || null)}
                    options={[{ value: '', label: '—' }, ...stages.map(s => ({ value: s.id, label: s.name }))]}
                  />
                </td>
                <td>
                  <Select
                    disabled={!canWrite}
                    value={r.kind}
                    onValueChange={v => setCell(idx, 'kind', v as FinishItemKind)}
                    options={FINISH_ITEM_KINDS.map(k => ({ value: k, label: tt(KIND_LABEL[k]) }))}
                  />
                </td>
                <td>
                  <Input disabled={!canWrite} value={r.name} onChange={e => setCell(idx, 'name', e.target.value)} />
                </td>
                <td>
                  <Select
                    disabled={!canWrite}
                    value={r.calcBasis}
                    onValueChange={v => setCell(idx, 'calcBasis', v as FinishCalcBasis)}
                    options={FINISH_CALC_BASES.map(b => ({ value: b, label: tt(`objects.dev.basis.${b}`) }))}
                  />
                </td>
                <td><Input disabled={!canWrite} inputMode="decimal" value={r.normQty} onChange={e => setCell(idx, 'normQty', e.target.value)} /></td>
                <td><Input disabled={!canWrite} inputMode="decimal" value={r.wastePct} onChange={e => setCell(idx, 'wastePct', e.target.value)} /></td>
                <td><Input disabled={!canWrite} inputMode="decimal" value={r.price} onChange={e => setCell(idx, 'price', e.target.value)} /></td>
                <td><Input disabled={!canWrite || r.costPrice === null} inputMode="decimal" value={r.costPrice ?? ''} onChange={e => setCell(idx, 'costPrice', e.target.value)} /></td>
                {canWrite && (
                  <td>
                    <Button size="sm" variant="ghost" onClick={() => setRows(prev => prev.filter((_, i) => i !== idx))}>
                      <Trash2 size={13} />
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
