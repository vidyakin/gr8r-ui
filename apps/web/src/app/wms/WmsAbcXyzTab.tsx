/* Вкладка 4 WMS: ABC/XYZ-анализ спроса, матрица 3×3 (AX..CZ) и сохранение классов для правил размещения. */
import * as React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { ABC_CLASSES, XYZ_CLASSES, type AbcXyzBasis, type AbcXyzCode } from '@erp/shared';
import { Badge, Button, Select, Skeleton, toast, type Tone } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { Panel } from '@/components/erp/panel';
import { fmtAmount, fmtDateTime, fmtNumber, useT } from '@/i18n';
import { unitSymbol, useUnits } from '../catalog/data';
import { useWmsAbcXyz, useWmsApi, type WmsAbcXyzItem, type WmsAbcXyzReport } from './wms-data';
import { ZONE_TONE } from './WmsStructureDialogs';

const PERIODS = [30, 90, 180, 365] as const;

const CLASS_TONE: Record<'A' | 'B' | 'C', Tone> = { A: 'green', B: 'amber', C: 'gray' };

export function WmsAbcXyzTab({ warehouseId, editable }: { warehouseId: string; editable: boolean }) {
  const t = useT();
  const units = useUnits();
  const api = useWmsApi();
  const [days, setDays] = React.useState<number>(90);
  const [basis, setBasis] = React.useState<AbcXyzBasis>('amount');
  const [applying, setApplying] = React.useState(false);

  const report = useWmsAbcXyz({ warehouseId, days, basis });
  const costVisible = report.data?.costVisible ?? false;

  const applyClasses = async () => {
    if (applying) return;
    setApplying(true);
    const res = await api<WmsAbcXyzReport>('POST', '/wms/abc-xyz/apply', { warehouseId, days, basis });
    setApplying(false);
    if (res) toast.success(t('wms.abcXyz.appliedToast', { n: res.savedCount }));
  };

  const columns = React.useMemo<Column<WmsAbcXyzItem>[]>(() => [
    { id: 'product', header: t('wms.abcXyz.col.product'), width: 250, value: r => r.productName, cell: r => <span className="trunc" style={{ fontWeight: 450 }}>{r.productName}</span> },
    { id: 'sku', header: t('wms.abcXyz.col.sku'), width: 120, value: r => r.sku, cell: r => <span className="mono muted">{r.sku || '—'}</span> },
    {
      id: 'class',
      header: t('wms.abcXyz.col.class'),
      width: 90,
      value: r => r.combinedClass,
      cell: r => <Badge tone={CLASS_TONE[r.abcClass]}>{r.combinedClass}</Badge>,
    },
    {
      id: 'qty',
      header: t('wms.abcXyz.col.qty'),
      width: 120,
      align: 'right',
      value: r => Number(r.demandQty),
      cell: r => <span className="num">{fmtNumber(r.demandQty, { maximumFractionDigits: 3 })} <span className="faint">{unitSymbol(units.data, r.unitCode)}</span></span>,
    },
    ...(costVisible ? [{
      id: 'amount',
      header: t('wms.abcXyz.col.amount'),
      width: 130,
      align: 'right' as const,
      value: (r: WmsAbcXyzItem) => Number(r.demandAmount ?? 0),
      cell: (r: WmsAbcXyzItem) => <span className="num">{r.demandAmount === null ? '—' : fmtAmount(r.demandAmount)}</span>,
    }] : []),
    { id: 'cv', header: t('wms.abcXyz.col.cv'), width: 90, align: 'right', value: r => Number(r.cv), cell: r => <span className="num muted">{fmtNumber(r.cv, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</span> },
    { id: 'share', header: t('wms.abcXyz.col.share'), width: 90, align: 'right', value: r => Number(r.sharePct), cell: r => <span className="num">{fmtNumber(r.sharePct)}%</span> },
    { id: 'cumulative', header: t('wms.abcXyz.col.cumulative'), width: 100, align: 'right', value: r => Number(r.cumulativePct), cell: r => <span className="num muted">{fmtNumber(r.cumulativePct)}%</span> },
    {
      id: 'zone',
      header: t('wms.abcXyz.col.recommendedZone'),
      width: 140,
      value: r => r.recommendedZoneKind,
      cell: r => <Badge tone={ZONE_TONE[r.recommendedZoneKind]}>{t(`wms.zoneKinds.${r.recommendedZoneKind}`)}</Badge>,
    },
  ], [t, units.data, costVisible]);

  const table = useDataTable(columns, { sort: { id: 'cumulative', dir: 1 } });

  return (
    <div className="grid gap-4" style={{ padding: 16 }}>
      <div className="row justify-between gap-3 flex-wrap">
        <div className="row gap-2 flex-wrap">
          <Select
            size="sm"
            aria-label={t('wms.abcXyz.periodLabel')}
            value={String(days)}
            onValueChange={v => setDays(Number(v))}
            options={PERIODS.map(d => ({ value: String(d), label: t('wms.abcXyz.daysOption', { n: d }) }))}
          />
          <Select
            size="sm"
            aria-label={t('wms.abcXyz.basisLabel')}
            value={basis}
            onValueChange={v => setBasis(v as AbcXyzBasis)}
            options={[
              { value: 'amount', label: t('wms.abcXyz.basisAmount') },
              { value: 'qty', label: t('wms.abcXyz.basisQty') },
            ]}
          />
          <span className="muted" style={{ fontSize: 12 }}>
            {report.data?.savedAt
              ? t('wms.abcXyz.lastSaved', { date: fmtDateTime(report.data.savedAt), n: report.data.savedCount })
              : t('wms.abcXyz.notSavedYet')}
          </span>
        </div>
        {editable && (
          <Button variant="primary" size="sm" disabled={applying || report.isPending || !(report.data?.items.length)} onClick={() => void applyClasses()}>
            <CheckCircle2 size={14} /> {t('wms.abcXyz.applyButton')}
          </Button>
        )}
      </div>

      {report.isPending ? <Skeleton w="100%" h={120} /> : (
        <>
          <Panel title={t('wms.abcXyz.matrixTitle')}>
            <div className="grid gap-2 sm:grid-cols-3">
              {ABC_CLASSES.map(abc =>
                XYZ_CLASSES.map(xyz => {
                  const code = `${abc}${xyz}` as AbcXyzCode;
                  const cell = report.data?.matrix[code];
                  const kind = cell?.recommendedZoneKind ?? 'storage';
                  return (
                    <div key={code} className="srow" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
                      <div className="row justify-between w-full mb-1">
                        <Badge tone={CLASS_TONE[abc]}>{code}</Badge>
                        <Badge tone={ZONE_TONE[kind]}>{t(`wms.zoneKinds.${kind}`)}</Badge>
                      </div>
                      <div className="row justify-between w-full">
                        <span style={{ fontWeight: 600 }}>{t('wms.abcXyz.itemsCount', { n: cell?.count ?? 0 })}</span>
                        <span className="num muted">
                          {costVisible && basis === 'amount' && cell?.demandAmount !== null
                            ? fmtAmount(cell?.demandAmount ?? '0')
                            : fmtNumber(cell?.demandQty ?? '0', { maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>
                  );
                }),
              )}
            </div>
          </Panel>

          <DataTable
            aria-label={t('wms.tabs.abcXyz')}
            columns={columns}
            rows={report.data?.items ?? []}
            table={table}
            getId={r => r.productId}
            empty={<p className="muted p-4">{t('wms.abcXyz.empty')}</p>}
          />
        </>
      )}
    </div>
  );
}
