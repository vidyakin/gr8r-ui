/* Производство → Спецтехника: реестр спецтехники (kind = 'special'), работающий даже при отключённом модуле «Транспорт».
   Использует /production/machinery (таблица vehicles с жёстким kind = 'special' и учётом моточасов). */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Truck } from 'lucide-react';
import { FUEL_TYPES, VEHICLE_STATUSES, type FleetMeterType, type FuelType, type VehicleStatus } from '@erp/shared';
import { Badge, Button, EmptyState, Skeleton, Switch, toast } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { fmtNumber, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useWorkspace } from '../data/store';
import { useIsAdmin } from '../catalog/data';
import { call, useWsId } from '../meta/data';
import { useMembersWith } from '../positions/data';
import { fleetKey, type Vehicle } from '../fleet/data';
import { FleetHead, FormDialog, intOrNull, num, type FieldDef, type Values } from '../fleet/parts';

const NONE = 'none';
const STATUS_TONE = { active: 'green', repair: 'amber', inactive: 'gray' } as const;
const machineryKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'production', 'machinery', ...rest] as const;

const toValues = (v: Vehicle | null): Values => ({
  plate: v?.plate ?? '',
  name: v?.name ?? '',
  make: v?.make ?? '',
  model: v?.model ?? '',
  vin: v?.vin ?? '',
  year: v?.year ? String(v.year) : '',
  fuelType: v?.fuelType ?? 'diesel',
  fuelNormSummer: v?.fuelNormSummer ? String(Number(v.fuelNormSummer)) : '',
  fuelNormWinter: v?.fuelNormWinter ? String(Number(v.fuelNormWinter)) : '',
  tankL: v?.tankL ? String(Number(v.tankL)) : '',
  meterType: v?.meterType ?? 'engine_hours',
  engineHours: v ? String(Number(v.engineHours ?? 0)) : '0',
  odometer: v ? String(Number(v.odometer)) : '0',
  status: v?.status ?? 'active',
  driverMemberId: v?.driverMemberId ?? NONE,
  comment: v?.comment ?? '',
});

const toPayload = (v: Values) => ({
  plate: String(v.plate).trim(),
  name: String(v.name).trim(),
  kind: 'special' as const,
  make: String(v.make).trim(),
  model: String(v.model).trim(),
  vin: String(v.vin).trim(),
  year: intOrNull(v.year),
  fuelType: v.fuelType as FuelType,
  fuelNormSummer: num(v.fuelNormSummer) ?? null,
  fuelNormWinter: num(v.fuelNormWinter) ?? null,
  tankL: num(v.tankL) ?? null,
  meterType: (v.meterType as FleetMeterType) || 'engine_hours',
  engineHours: num(v.engineHours) ?? '0',
  odometer: num(v.odometer) ?? '0',
  status: v.status as VehicleStatus,
  driverMemberId: v.driverMemberId === NONE ? null : String(v.driverMemberId),
  comment: String(v.comment),
});

function MachineryDialog({ item, onClose }: { item: Vehicle | null; onClose: () => void }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const members = useMembersWith(useWorkspace().data.members, 'driver', [item?.driverMemberId]);

  const mutate = async (method: 'POST' | 'PATCH', path: string, body?: unknown) => {
    try {
      await call(ws, method, `/production/machinery${path}`, body);
      void qc.invalidateQueries({ queryKey: machineryKey(ws) });
      void qc.invalidateQueries({ queryKey: fleetKey(ws) });
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  const fields: FieldDef[] = [
    { key: 'plate', label: t('fleet.vehicle.plate'), type: 'text', required: true },
    { key: 'name', label: t('fleet.vehicle.name'), type: 'text' },
    { key: 'make', label: t('fleet.vehicle.make'), type: 'text' },
    { key: 'model', label: t('fleet.vehicle.model'), type: 'text' },
    { key: 'vin', label: t('fleet.vehicle.vin'), type: 'text' },
    { key: 'year', label: t('fleet.vehicle.year'), type: 'number' },
    { key: 'fuelType', label: t('fleet.vehicle.fuelType'), type: 'select', options: FUEL_TYPES.map(k => ({ value: k, label: t(`fleet.fuelType.${k}`) })) },
    { key: 'fuelNormSummer', label: t('fleet.vehicle.normSummer'), type: 'number', hint: t('fleet.vehicle.normHint') },
    { key: 'fuelNormWinter', label: t('fleet.vehicle.normWinter'), type: 'number' },
    { key: 'tankL', label: t('fleet.vehicle.tank'), type: 'number' },
    {
      key: 'meterType',
      label: t('fleet.vehicle.meterType'),
      type: 'select',
      options: [
        { value: 'engine_hours', label: t('fleet.meterType.engine_hours') },
        { value: 'odometer', label: t('fleet.meterType.odometer') },
      ],
    },
    { key: 'engineHours', label: t('fleet.vehicle.engineHours'), type: 'number', when: v => v.meterType === 'engine_hours' },
    { key: 'odometer', label: t('fleet.vehicle.odometer'), type: 'number', when: v => v.meterType !== 'engine_hours' },
    { key: 'status', label: t('fleet.vehicle.status'), type: 'select', options: VEHICLE_STATUSES.map(k => ({ value: k, label: t(`fleet.vehicleStatus.${k}`) })) },
    { key: 'driverMemberId', label: t('fleet.vehicle.driver'), type: 'select', options: [{ value: NONE, label: t('fleet.vehicle.noDriver') }, ...members.map(m => ({ value: m.id, label: m.name }))] },
    { key: 'comment', label: t('fleet.comment'), type: 'textarea' },
  ];

  return (
    <FormDialog
      title={item ? `${item.plate} ${item.name}`.trim() : t('fleet.machinery.new')}
      fields={fields}
      initial={toValues(item)}
      size="lg"
      onClose={onClose}
      onSubmit={v => (item ? mutate('PATCH', `/${item.id}`, toPayload(v)) : mutate('POST', '', toPayload(v)))}
      footerExtra={
        item && isAdmin ? (
          <Button
            variant="ghost"
            onClick={async () => {
              if (await mutate('POST', `/${item.id}/${item.archivedAt ? 'restore' : 'archive'}`)) onClose();
            }}
          >
            {item.archivedAt ? t('fleet.restore') : t('fleet.archive')}
          </Button>
        ) : null
      }
    />
  );
}

export function MachineryPage() {
  const t = useT();
  const ws = useWsId();
  const [archived, setArchived] = React.useState(false);
  const [edit, setEdit] = React.useState<Vehicle | 'new' | null>(null);
  const list = useQuery({
    queryKey: machineryKey(ws, archived),
    queryFn: () => call<{ items: Vehicle[] }>(ws, 'GET', `/production/machinery${archived ? '?archived=true' : ''}`),
  });
  const rows = list.data?.items ?? [];

  const columns = React.useMemo<Column<Vehicle>[]>(
    () => [
      { id: 'plate', header: t('fleet.vehicle.plate'), width: 130, value: r => r.plate, cell: r => <b>{r.plate}</b> },
      { id: 'name', header: t('fleet.vehicle.name'), width: 220, value: r => `${r.name} ${r.make} ${r.model}`, cell: r => r.name || `${r.make} ${r.model}`.trim() || '—' },
      { id: 'model', header: t('fleet.vehicle.make'), width: 170, value: r => `${r.make} ${r.model}`, cell: r => `${r.make} ${r.model}`.trim() || '—' },
      { id: 'driver', header: t('fleet.vehicle.driver'), width: 160, value: r => r.driverName ?? '', cell: r => r.driverName ?? <span className="faint">—</span> },
      {
        id: 'meter',
        header: t('fleet.vehicle.engineHours'),
        width: 130,
        align: 'right',
        value: r => (r.meterType === 'engine_hours' ? Number(r.engineHours ?? 0) : Number(r.odometer)),
        cell: r => (
          <span className="num">
            {r.meterType === 'engine_hours' ? `${fmtNumber(r.engineHours ?? 0)} м/ч` : `${fmtNumber(r.odometer)} км`}
          </span>
        ),
      },
      { id: 'status', header: t('fleet.vehicle.status'), width: 120, value: r => r.status, cell: r => <Badge tone={r.archivedAt ? 'gray' : STATUS_TONE[r.status]}>{r.archivedAt ? t('fleet.archived') : t(`fleet.vehicleStatus.${r.status}`)}</Badge> },
    ],
    [t],
  );
  const table = useDataTable(columns, { sort: { id: 'plate', dir: 1 } });

  return (
    <div className="page flush">
      <FleetHead
        title={t('fleet.machinery.title')}
        lead={t('fleet.machinery.lead')}
        actions={
          <>
            <label className="row" style={{ gap: 6, fontSize: 12 }}>
              <Switch checked={archived} aria-label={t('fleet.showArchived')} onChange={e => setArchived(e.target.checked)} />
              {t('fleet.showArchived')}
            </label>
            <Button size="sm" onClick={() => setEdit('new')}>
              <Plus size={13} />
              {t('fleet.machinery.new')}
            </Button>
          </>
        }
      />
      {list.isPending ? (
        <div style={{ padding: 16 }}><Skeleton w="100%" h={36} /></div>
      ) : (
        <DataTable
          aria-label={t('fleet.machinery.title')}
          columns={columns}
          rows={rows}
          table={table}
          getId={r => r.id}
          onRowClick={r => setEdit(r)}
          empty={<EmptyState icon={<Truck size={20} />} title={t('fleet.machinery.empty')}>{t('fleet.machinery.emptyHint')}</EmptyState>}
        />
      )}
      {edit && <MachineryDialog key={edit === 'new' ? 'new' : edit.id} item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}
