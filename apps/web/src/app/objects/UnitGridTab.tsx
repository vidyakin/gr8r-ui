/* Вкладка «Шахматка» в карточке объекта (модуль development, задача 1537):
   сетка Этажи сверху вниз × Квартиры, фильтры, мультивыбор этажей/квартир, массовые действия и генерация КС-2. */
import * as React from 'react';
import { FileCheck2, Grid3x3 } from 'lucide-react';
import { UNIT_STAGE_STATUSES, type UnitStageStatus } from '@erp/shared';
import { Button, Checkbox, EmptyState, Field, Select, Skeleton, toast, Badge } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useBrigades } from './shifts-data';
import { useObjectGrid, useObjectGridApi, type GridUnit } from './grid-data';
import { UnitGridDrawer } from './UnitGridDrawer';

const CELL_BG: Record<UnitStageStatus, { bg: string; border: string; text: string }> = {
  not_started: { bg: 'var(--bg-subtle)', border: 'var(--border)', text: 'var(--text-muted)' },
  in_progress: { bg: 'rgba(59,130,246,0.12)', border: 'rgba(59,130,246,0.45)', text: 'var(--text)' },
  ready_for_inspection: { bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.55)', text: 'var(--text)' },
  rework: { bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.55)', text: 'var(--text)' },
  accepted: { bg: 'rgba(34,197,94,0.15)', border: 'rgba(34,197,94,0.55)', text: 'var(--text)' },
};

export function UnitGridTab({ objectId, canWrite }: { objectId: string; canWrite: boolean }) {
  const tt = useT();
  const grid = useObjectGrid(objectId);
  const brigadesQuery = useBrigades();
  const api = useObjectGridApi(objectId);

  const [entranceIdx, setEntranceIdx] = React.useState(0);
  const [stageId, setStageId] = React.useState<string>('all');
  const [onlyDefects, setOnlyDefects] = React.useState(false);
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [activeUnitId, setActiveUnitId] = React.useState<string | null>(null);
  const [bulkStatus, setBulkStatus] = React.useState<UnitStageStatus | ''>('');
  const [bulkBrigade, setBulkBrigade] = React.useState<string>('');
  const [bulkPkg, setBulkPkg] = React.useState<string>('');
  const [busy, setBusy] = React.useState(false);

  const data = grid.data;
  const stages = data?.stages ?? [];
  const packages = data?.packages ?? [];
  const entrances = data?.entrances ?? [];
  const brigades = brigadesQuery.data ?? [];
  const currentEntrance = entrances[entranceIdx] ?? entrances[0] ?? null;

  const allUnits = React.useMemo(() => entrances.flatMap(e => e.floors.flatMap(f => f.units)), [entrances]);
  const activeUnit = activeUnitId ? allUnits.find(u => u.id === activeUnitId) ?? null : null;

  const toggleUnit = (id: string) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleFloor = (units: GridUnit[]) =>
    setSelected(prev => {
      const next = new Set(prev);
      const allSel = units.every(u => next.has(u.id));
      for (const u of units) {
        if (allSel) next.delete(u.id);
        else next.add(u.id);
      }
      return next;
    });

  const applyBulk = async () => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const res = await api.bulk({
        unitIds: [...selected],
        ...(bulkPkg ? { finishPackageId: bulkPkg } : {}),
        ...(stageId !== 'all' ? { stageId } : {}),
        ...(stageId !== 'all' && bulkStatus ? { status: bulkStatus } : {}),
        ...(stageId !== 'all' && bulkBrigade ? { brigadeId: bulkBrigade } : {}),
      });
      toast.success(tt('objects.dev.gridBulkDone', { n: res.updated }));
      setSelected(new Set());
      setBulkStatus('');
      setBulkBrigade('');
      setBulkPkg('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const makeCustomerAct = async () => {
    setBusy(true);
    try {
      const res = await api.createAct({
        target: 'customer_act',
        ...(selected.size ? { unitIds: [...selected] } : {}),
        ...(stageId !== 'all' ? { stageId } : {}),
      });
      toast.success(tt('objects.dev.gridActDone', { number: res.number, lines: res.lineCount }));
      setSelected(new Set());
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (grid.isPending) return <Skeleton w="100%" h={160} />;
  if (!entrances.length) {
    return (
      <EmptyState icon={<Grid3x3 size={20} />} title={tt('objects.dev.unitEmpty')}>
        {tt('objects.dev.unitEmptyHint')}
      </EmptyState>
    );
  }

  return (
    <div className="col" style={{ gap: 12, paddingTop: 12 }}>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        {entrances.length > 1 && (
          <div className="row" style={{ gap: 4 }}>
            {entrances.map((ent, idx) => (
              <Button key={ent.entrance || idx} size="sm" variant={idx === entranceIdx ? 'primary' : 'secondary'} onClick={() => setEntranceIdx(idx)}>
                {ent.entrance ? tt('objects.dev.gridEntranceLabel', { name: ent.entrance }) : `#${idx + 1}`}
              </Button>
            ))}
          </div>
        )}
        <Field label={tt('objects.dev.stageName')}>
          {p => (
            <Select
              {...p}
              value={stageId}
              onValueChange={setStageId}
              options={[{ value: 'all', label: tt('objects.dev.gridAllProgress') }, ...stages.map(s => ({ value: s.id, label: s.name }))]}
            />
          )}
        </Field>
        <label className="row" style={{ gap: 6, fontSize: 13, cursor: 'pointer', paddingBottom: 6 }}>
          <Checkbox checked={onlyDefects} onChange={e => setOnlyDefects(e.target.checked)} />
          <span>{tt('objects.dev.defOnlyWithDefects')}</span>
        </label>
        <span style={{ flex: 1 }} />
        {canWrite && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void makeCustomerAct()}>
            <FileCheck2 size={14} />
            {tt('objects.dev.gridMakeAct')}
          </Button>
        )}
      </div>

      {canWrite && selected.size > 0 && (
        <div
          className="row"
          style={{ gap: 8, padding: '8px 12px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-subtle)', alignItems: 'center', flexWrap: 'wrap' }}
        >
          <strong style={{ fontSize: 13 }}>{tt('objects.dev.gridSelected', { n: selected.size })}</strong>
          <Select
            value={bulkPkg}
            onValueChange={setBulkPkg}
            options={[{ value: '', label: tt('objects.dev.unitPackage') }, ...packages.map(p => ({ value: p.id, label: p.name }))]}
          />
          {stageId !== 'all' && (
            <>
              <Select
                value={bulkStatus}
                onValueChange={v => setBulkStatus(v as UnitStageStatus | '')}
                options={[{ value: '', label: tt('objects.dev.unitStatus') }, ...UNIT_STAGE_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.stageStatus.${s}`) }))]}
              />
              <Select
                value={bulkBrigade}
                onValueChange={setBulkBrigade}
                options={[{ value: '', label: tt('objects.dev.gridBrigade') }, ...brigades.map(b => ({ value: b.id, label: b.name }))]}
              />
            </>
          )}
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void applyBulk()}>{tt('objects.dev.gridApplyBulk')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{tt('objects.dev.gridClearSel')}</Button>
        </div>
      )}

      {currentEntrance && (
        <div className="col" style={{ gap: 6, overflowX: 'auto', paddingBottom: 16 }}>
          {currentEntrance.floors.map(fl => {
            const allFloorSelected = fl.units.length > 0 && fl.units.every(u => selected.has(u.id));
            return (
              <div key={fl.floor} className="row" style={{ gap: 8, alignItems: 'center' }}>
                <label className="row" style={{ gap: 6, minWidth: 82, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                  {canWrite && <Checkbox checked={allFloorSelected} onChange={() => toggleFloor(fl.units)} />}
                  <span>{tt('objects.dev.gridFloorLabel', { n: fl.floor })}</span>
                </label>
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  {fl.units.filter(u => !onlyDefects || u.openDefects > 0).map(u => {
                    const cellStatus: UnitStageStatus =
                      stageId === 'all'
                        ? u.progressPct >= 100
                          ? 'accepted'
                          : u.progressPct > 0
                            ? 'in_progress'
                            : 'not_started'
                        : (u.stages[stageId]?.status ?? 'not_started');
                    const style = CELL_BG[cellStatus];
                    const isSel = selected.has(u.id);
                    return (
                      <div
                        key={u.id}
                        style={{
                          minWidth: 88,
                          padding: '6px 8px',
                          borderRadius: 6,
                          background: style.bg,
                          border: isSel ? '2px solid var(--accent)' : `1px solid ${style.border}`,
                          color: style.text,
                          cursor: 'pointer',
                          display: 'grid',
                          gap: 2,
                        }}
                        onClick={() => setActiveUnitId(u.id)}
                      >
                        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong className="mono" style={{ fontSize: 12 }}>№{u.number}</strong>
                          <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                            {u.openDefects > 0 && (
                              <Badge tone="red" title={tt('objects.dev.defOpenCount', { n: u.openDefects })}>
                                {u.openDefects}
                              </Badge>
                            )}
                            {canWrite && (
                              <span onClick={e => e.stopPropagation()}>
                                <Checkbox checked={isSel} onChange={() => toggleUnit(u.id)} />
                              </span>
                            )}
                          </div>
                        </div>
                        <div style={{ fontSize: 11, opacity: 0.85 }}>
                          {stageId === 'all' ? `${u.progressPct}% · ${u.totalArea}м²` : tt(`objects.dev.stageStatus.${cellStatus}`)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activeUnit && (
        <UnitGridDrawer
          objectId={objectId}
          unit={activeUnit}
          stages={stages}
          packages={packages}
          brigades={brigades}
          canWrite={canWrite}
          onUpdateStage={api.updateStage}
          onClose={() => setActiveUnitId(null)}
        />
      )}
    </div>
  );
}
