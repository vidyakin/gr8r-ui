/* Боковая панель (Drawer) квартиры на шахматке (задача 1537): площади, пакет, этапы со статусами и бригадами. */
import * as React from 'react';
import { UNIT_STAGE_STATUSES, type UnitStageStatus } from '@erp/shared';
import { Badge, Progress, Select, toast } from '@/components/ui';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import type { FinishPackage, FinishStage } from './templates-data';
import type { GridUnit } from './grid-data';

interface Props {
  unit: GridUnit;
  stages: FinishStage[];
  packages: FinishPackage[];
  brigades: { id: string; name: string }[];
  canWrite: boolean;
  onUpdateStage: (unitId: string, stageId: string, body: { status?: UnitStageStatus; brigadeId?: string | null }) => Promise<unknown>;
  onClose: () => void;
}

const stageTone = (s: UnitStageStatus) => (s === 'accepted' ? 'green' : s === 'rework' ? 'red' : s === 'ready_for_inspection' ? 'amber' : s === 'in_progress' ? 'neutral' : 'gray');

export function UnitGridDrawer({ unit, stages, packages, brigades, canWrite, onUpdateStage, onClose }: Props) {
  const tt = useT();
  const [busyStage, setBusyStage] = React.useState<string | null>(null);
  const pkg = packages.find(p => p.id === unit.finishPackageId);

  const change = async (stageId: string, patch: { status?: UnitStageStatus; brigadeId?: string | null }) => {
    setBusyStage(stageId);
    try {
      await onUpdateStage(unit.id, stageId, patch);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyStage(null);
    }
  };

  return (
    <EntityDrawer
      trackName="unit-grid-drawer"
      label={`${tt('objects.dev.unitNumber')} ${unit.number}`}
      crumb={<span className="faint">{unit.entrance ? `${tt('objects.dev.unitEntrance')} ${unit.entrance} · ` : ''}{tt('objects.dev.gridFloorLabel', { n: unit.floor })}</span>}
      title={`№ ${unit.number}`}
      subtitle={`${unit.totalArea} м²${unit.layoutCode ? ` · ${unit.layoutCode}` : ''}${pkg ? ` · ${pkg.name}` : ''}`}
      onClose={onClose}
    >
      <div className="col" style={{ gap: 14, padding: 16 }}>
        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
          <Progress value={unit.progressPct} tone={unit.progressPct >= 100 ? 'green' : undefined} />
          <strong className="num" style={{ fontSize: 13 }}>{unit.progressPct}%</strong>
        </div>

        {!stages.length ? (
          <p className="faint" style={{ fontSize: 13 }}>{tt('objects.dev.gridNoStages')}</p>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            {stages.map(st => {
              const cell = unit.stages[st.id];
              const status: UnitStageStatus = cell?.status ?? 'not_started';
              return (
                <div
                  key={st.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 10,
                    display: 'grid',
                    gap: 8,
                  }}
                >
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 500, fontSize: 13 }}>{st.name}</span>
                    <Badge tone={stageTone(status)} dot>{tt(`objects.dev.stageStatus.${status}`)}</Badge>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <Select
                      disabled={!canWrite || busyStage === st.id}
                      value={status}
                      onValueChange={v => void change(st.id, { status: v as UnitStageStatus })}
                      options={UNIT_STAGE_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.stageStatus.${s}`) }))}
                    />
                    <Select
                      disabled={!canWrite || busyStage === st.id}
                      value={cell?.brigadeId ?? ''}
                      onValueChange={v => void change(st.id, { brigadeId: v || null })}
                      options={[{ value: '', label: tt('objects.dev.gridBrigade') }, ...brigades.map(b => ({ value: b.id, label: b.name }))]}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </EntityDrawer>
  );
}
