/* Вкладка 1 WMS: зоны (с цветными бейджами), стеллажи (с генератором ячеек) и таблица ячеек. */
import * as React from 'react';
import { Archive, Grid3x3, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, IconButton, Select, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { Panel } from '@/components/erp/panel';
import { fmtNumber, useT } from '@/i18n';
import { useDocsApi, useWarehouseBins, type WarehouseBin } from '../docs/data';
import { useWmsApi, useWmsRacks, useWmsZones, type WmsRack, type WmsZone } from './wms-data';
import { GenerateBinsDialog, RackDialog, WmsBinDialog, ZONE_TONE, ZoneDialog } from './WmsStructureDialogs';

export function WmsStructureTab({ warehouseId, editable }: { warehouseId: string; editable: boolean }) {
  const t = useT();
  const zones = useWmsZones(warehouseId);
  const racks = useWmsRacks(warehouseId);
  const bins = useWarehouseBins(warehouseId);
  const wmsApi = useWmsApi();
  const docsApi = useDocsApi();

  const [zoneModal, setZoneModal] = React.useState<{ zone?: WmsZone } | null>(null);
  const [rackModal, setRackModal] = React.useState<{ rack?: WmsRack } | null>(null);
  const [genRack, setGenRack] = React.useState<WmsRack | null>(null);
  const [binModal, setBinModal] = React.useState<{ bin?: WarehouseBin } | null>(null);
  const [deletingZone, setDeletingZone] = React.useState<WmsZone | null>(null);
  const [deletingRack, setDeletingRack] = React.useState<WmsRack | null>(null);
  const [zoneFilter, setZoneFilter] = React.useState('all');
  const [rackFilter, setRackFilter] = React.useState('all');

  const zoneMap = React.useMemo(() => new Map((zones.data ?? []).map(z => [z.id, z])), [zones.data]);
  const rackMap = React.useMemo(() => new Map((racks.data ?? []).map(r => [r.id, r])), [racks.data]);

  const filteredBins = React.useMemo(() => {
    return (bins.data ?? []).filter(b => {
      if (zoneFilter !== 'all' && b.zoneId !== zoneFilter) return false;
      if (rackFilter !== 'all' && b.rackId !== rackFilter) return false;
      return true;
    });
  }, [bins.data, zoneFilter, rackFilter]);

  const binColumns = React.useMemo<Column<WarehouseBin>[]>(() => [
    { id: 'code', header: t('wms.structure.fields.code'), width: 150, value: r => r.code, cell: r => <span className="mono" style={{ fontWeight: 500 }}>{r.code}</span> },
    { id: 'name', header: t('wms.structure.fields.name'), width: 200, value: r => r.name, cell: r => <span className="trunc">{r.name || <span className="faint">—</span>}</span> },
    {
      id: 'binType',
      header: t('wms.structure.fields.binType'),
      width: 110,
      value: r => r.binType ?? 'shelf',
      cell: r => <Badge tone="gray">{t(`wms.binTypes.${(r.binType ?? 'shelf') as 'shelf'}`)}</Badge>,
    },
    {
      id: 'zone',
      header: t('wms.structure.fields.zone'),
      width: 150,
      value: r => zoneMap.get(r.zoneId ?? '')?.code ?? r.zone ?? '',
      cell: r => {
        const z = r.zoneId ? zoneMap.get(r.zoneId) : undefined;
        return z ? <Badge tone={ZONE_TONE[z.kind]}>{z.code} · {z.name}</Badge> : <span className="muted">{r.zone || '—'}</span>;
      },
    },
    {
      id: 'rack',
      header: t('wms.structure.fields.rack'),
      width: 110,
      value: r => rackMap.get(r.rackId ?? '')?.code ?? r.rack ?? '',
      cell: r => <span className="mono muted">{rackMap.get(r.rackId ?? '')?.code ?? (r.rack || '—')}</span>,
    },
    { id: 'sortOrder', header: t('wms.structure.fields.sortOrder'), width: 90, align: 'right', value: r => r.sortOrder ?? 0, cell: r => <span className="num muted">{fmtNumber(r.sortOrder ?? 0)}</span> },
    {
      id: 'maxWeightKg',
      header: t('wms.structure.fields.maxWeightKg'),
      width: 120,
      align: 'right',
      value: r => Number(r.maxWeightKg ?? 0),
      cell: r => (r.maxWeightKg ? <span className="num">{fmtNumber(r.maxWeightKg)}</span> : <span className="faint">—</span>),
    },
    {
      id: 'active',
      header: t('wms.structure.fields.active'),
      width: 100,
      value: r => (r.active ? 1 : 0),
      cell: r => <Badge tone={r.active ? 'green' : 'gray'}>{r.active ? t('wms.structure.fields.active') : t('common.inactive')}</Badge>,
    },
    ...(editable ? [{
      id: 'actions',
      header: '',
      width: 96,
      cell: (r: WarehouseBin) => (
        <div className="row justify-end gap-1" onClick={e => e.stopPropagation()}>
          <IconButton size="xs" label={t('settings.warehouses.bins.edit', { code: r.code })} onClick={() => setBinModal({ bin: r })}><Pencil size={14} /></IconButton>
          {r.active ? (
            <IconButton size="xs" label={t('settings.warehouses.bins.archive', { code: r.code })} onClick={() => void docsApi('DELETE', `/warehouses/${warehouseId}/bins/${r.id}`)}><Archive size={14} /></IconButton>
          ) : (
            <IconButton size="xs" label={t('settings.warehouses.bins.reactivate', { code: r.code })} onClick={() => void docsApi('PATCH', `/warehouses/${warehouseId}/bins/${r.id}`, { active: true })}><RotateCcw size={14} /></IconButton>
          )}
        </div>
      ),
    }] : []),
  ], [t, zoneMap, rackMap, editable, docsApi, warehouseId]);

  const binTable = useDataTable(binColumns, { sort: { id: 'sortOrder', dir: 1 } });

  return (
    <div className="grid gap-4" style={{ padding: 16 }}>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title={t('wms.structure.zonesTitle')}
          actions={editable ? <Button size="sm" variant="primary" onClick={() => setZoneModal({})}><Plus size={14} /> {t('wms.structure.addZone')}</Button> : null}
        >
          {zones.isPending ? <Skeleton w="100%" h={48} /> : (zones.data ?? []).length === 0 ? (
            <p className="muted">{t('wms.structure.noZones')}</p>
          ) : (
            <div className="srows-tight">
              {(zones.data ?? []).map(z => (
                <div key={z.id} className="srow">
                  <div className="min-w-0">
                    <div className="row gap-2 flex-wrap">
                      <span className="mono" style={{ fontWeight: 500 }}>{z.code}</span>
                      <span>{z.name}</span>
                      <Badge tone={ZONE_TONE[z.kind]}>{t(`wms.zoneKinds.${z.kind}`)}</Badge>
                      {!z.active && <Badge tone="gray">{t('common.inactive')}</Badge>}
                    </div>
                    <div className="d">
                      {t('wms.structure.fields.priority')}: {z.priority} · {t('wms.structure.racksCount', { n: z.rackCount })} · {t('wms.structure.binsCount', { n: z.binCount })}
                    </div>
                  </div>
                  {editable && (
                    <div className="row gap-1">
                      <IconButton size="xs" label={t('wms.structure.editZone')} onClick={() => setZoneModal({ zone: z })}><Pencil size={14} /></IconButton>
                      <IconButton size="xs" label={t('wms.structure.deleteZone')} onClick={() => setDeletingZone(z)}><Trash2 size={14} /></IconButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel
          title={t('wms.structure.racksTitle')}
          actions={editable ? <Button size="sm" variant="primary" onClick={() => setRackModal({})}><Plus size={14} /> {t('wms.structure.addRack')}</Button> : null}
        >
          {racks.isPending ? <Skeleton w="100%" h={48} /> : (racks.data ?? []).length === 0 ? (
            <p className="muted">{t('wms.structure.noRacks')}</p>
          ) : (
            <div className="srows-tight">
              {(racks.data ?? []).map(r => (
                <div key={r.id} className="srow">
                  <div className="min-w-0">
                    <div className="row gap-2 flex-wrap">
                      <span className="mono" style={{ fontWeight: 500 }}>{r.code}</span>
                      {r.name && <span>{r.name}</span>}
                      {r.zoneKind && <Badge tone={ZONE_TONE[r.zoneKind]}>{r.zoneCode}</Badge>}
                      {!r.active && <Badge tone="gray">{t('common.inactive')}</Badge>}
                    </div>
                    <div className="d">
                      {r.aisle ? `${t('wms.structure.fields.aisle')}: ${r.aisle} · ` : ''}
                      {r.levels} × {r.cellsPerLevel} · {t('wms.structure.binsCount', { n: r.binCount })}
                    </div>
                  </div>
                  {editable && (
                    <div className="row gap-1">
                      <Button size="sm" onClick={() => setGenRack(r)}><Grid3x3 size={14} /> {t('wms.structure.generateBins')}</Button>
                      <IconButton size="xs" label={t('wms.structure.editRack')} onClick={() => setRackModal({ rack: r })}><Pencil size={14} /></IconButton>
                      <IconButton size="xs" label={t('wms.structure.deleteRack')} onClick={() => setDeletingRack(r)}><Trash2 size={14} /></IconButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel
        title={t('wms.structure.binsTitle')}
        actions={
          <div className="row gap-2 flex-wrap">
            <Select
              size="sm"
              aria-label={t('wms.structure.fields.zone')}
              value={zoneFilter}
              onValueChange={setZoneFilter}
              options={[{ value: 'all', label: t('wms.structure.allZones') }, ...(zones.data ?? []).map(z => ({ value: z.id, label: `${z.code} · ${z.name}` }))]}
            />
            <Select
              size="sm"
              aria-label={t('wms.structure.fields.rack')}
              value={rackFilter}
              onValueChange={setRackFilter}
              options={[{ value: 'all', label: t('wms.structure.allRacks') }, ...(racks.data ?? []).map(r => ({ value: r.id, label: r.code }))]}
            />
            {editable && <Button size="sm" variant="primary" onClick={() => setBinModal({})}><Plus size={14} /> {t('settings.warehouses.bins.add')}</Button>}
          </div>
        }
      >
        {bins.isPending ? <Skeleton w="100%" h={48} /> : (
          <DataTable
            aria-label={t('wms.structure.binsTitle')}
            columns={binColumns}
            rows={filteredBins}
            table={binTable}
            getId={r => r.id}
            empty={<p className="muted p-4">{t('wms.structure.noBins')}</p>}
          />
        )}
      </Panel>

      {zoneModal && <ZoneDialog warehouseId={warehouseId} zone={zoneModal.zone} onClose={() => setZoneModal(null)} />}
      {rackModal && <RackDialog warehouseId={warehouseId} rack={rackModal.rack} zones={zones.data ?? []} onClose={() => setRackModal(null)} />}
      {genRack && <GenerateBinsDialog rack={genRack} onClose={() => setGenRack(null)} />}
      {binModal && <WmsBinDialog warehouseId={warehouseId} bin={binModal.bin} zones={zones.data ?? []} racks={racks.data ?? []} onClose={() => setBinModal(null)} />}

      <ConfirmDialog
        open={!!deletingZone}
        onOpenChange={open => !open && setDeletingZone(null)}
        title={t('wms.structure.deleteZone')}
        description={t('wms.structure.deleteZoneHint', { name: deletingZone?.name ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={async () => {
          if (deletingZone) await wmsApi('DELETE', `/wms/zones/${deletingZone.id}`);
        }}
      />
      <ConfirmDialog
        open={!!deletingRack}
        onOpenChange={open => !open && setDeletingRack(null)}
        title={t('wms.structure.deleteRack')}
        description={t('wms.structure.deleteRackHint', { name: deletingRack?.code ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={async () => {
          if (deletingRack) await wmsApi('DELETE', `/wms/racks/${deletingRack.id}`);
        }}
      />
    </div>
  );
}
