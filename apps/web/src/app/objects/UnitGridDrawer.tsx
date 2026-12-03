/* Боковая панель (Drawer) квартиры на шахматке (задачи 1537, 1539):
   площади, пакет, этапы с чек-листами приёмки и список замечаний технадзора квартиры. */
import * as React from 'react';
import { Camera, Plus } from 'lucide-react';
import { DEFECT_STATUSES, UNIT_STAGE_STATUSES, type DefectSeverity, type DefectStatus, type UnitStageStatus } from '@erp/shared';
import { Badge, Button, Checkbox, Progress, Select, toast } from '@/components/ui';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import type { FinishPackage, FinishStage } from './templates-data';
import type { GridUnit } from './grid-data';
import { useUnitDefectApi, useUnitDefects } from './defects-data';
import { DefectDialog } from './DefectDialog';

interface Props {
  objectId: string;
  unit: GridUnit;
  stages: FinishStage[];
  packages: FinishPackage[];
  brigades: { id: string; name: string }[];
  canWrite: boolean;
  onUpdateStage: (
    unitId: string,
    stageId: string,
    body: { status?: UnitStageStatus; brigadeId?: string | null; checklistState?: { itemId: string; passed: boolean; note?: string }[] },
  ) => Promise<unknown>;
  onClose: () => void;
}

const stageTone = (s: UnitStageStatus) => (s === 'accepted' ? 'green' : s === 'rework' ? 'red' : s === 'ready_for_inspection' ? 'amber' : s === 'in_progress' ? 'neutral' : 'gray');
const severityTone = (s: DefectSeverity) => (s === 'critical' ? 'red' : s === 'major' ? 'amber' : 'neutral');

export function UnitGridDrawer({ objectId, unit, stages, packages, brigades, canWrite, onUpdateStage, onClose }: Props) {
  const tt = useT();
  const [busyStage, setBusyStage] = React.useState<string | null>(null);
  const [addingDefect, setAddingDefect] = React.useState(false);
  const pkg = packages.find(p => p.id === unit.finishPackageId);
  const defectsQuery = useUnitDefects({ objectId, unitId: unit.id });
  const defectApi = useUnitDefectApi(objectId);

  const change = async (
    stageId: string,
    patch: { status?: UnitStageStatus; brigadeId?: string | null; checklistState?: { itemId: string; passed: boolean; note?: string }[] },
  ) => {
    setBusyStage(stageId);
    try {
      await onUpdateStage(unit.id, stageId, patch);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyStage(null);
    }
  };

  const toggleCheck = (st: FinishStage, itemId: string, passed: boolean) => {
    const existing = unit.stages[st.id]?.checklistState ?? [];
    const byId = new Map(existing.map(x => [x.itemId, x]));
    const next = st.defaultChecklist.map(c => ({
      itemId: c.id,
      passed: c.id === itemId ? passed : (byId.get(c.id)?.passed ?? false),
      ...(byId.get(c.id)?.note ? { note: byId.get(c.id)!.note } : {}),
    }));
    void change(st.id, { checklistState: next });
  };

  const defects = defectsQuery.data?.items ?? [];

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
              const checks = st.defaultChecklist ?? [];
              const stateMap = new Map((cell?.checklistState ?? []).map(x => [x.itemId, x.passed]));
              const passedCount = checks.filter(c => stateMap.get(c.id)).length;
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
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 500, fontSize: 13 }}>{st.name}</span>
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      {checks.length > 0 && <span className="num faint" style={{ fontSize: 11 }}>{passedCount}/{checks.length}</span>}
                      <Badge tone={stageTone(status)} dot>{tt(`objects.dev.stageStatus.${status}`)}</Badge>
                    </div>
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
                  {checks.length > 0 && (
                    <div className="col" style={{ gap: 4, paddingTop: 4, borderTop: '1px dashed var(--border)' }}>
                      <span className="faint" style={{ fontSize: 11 }}>{tt('objects.dev.defChecklistTitle')}</span>
                      {checks.map(c => {
                        const checked = stateMap.get(c.id) ?? false;
                        return (
                          <label key={c.id} className="row" style={{ gap: 6, fontSize: 12, cursor: canWrite ? 'pointer' : 'default', alignItems: 'center' }}>
                            <Checkbox
                              checked={checked}
                              disabled={!canWrite || busyStage === st.id}
                              onChange={e => toggleCheck(st, c.id, e.target.checked)}
                            />
                            <span style={{ textDecoration: checked ? 'line-through' : undefined, opacity: checked ? 0.7 : 1 }}>{c.title}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="col" style={{ gap: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <strong style={{ fontSize: 13 }}>{tt('objects.dev.defectsTitle')}</strong>
              {defects.length > 0 && <Badge tone={unit.openDefects > 0 ? 'red' : 'gray'}>{defects.length}</Badge>}
            </div>
            {canWrite && (
              <Button size="sm" variant="secondary" onClick={() => setAddingDefect(true)}>
                <Plus size={13} />
                {tt('objects.dev.defShortAdd')}
              </Button>
            )}
          </div>
          {!defects.length ? (
            <p className="faint" style={{ fontSize: 12 }}>{tt('objects.dev.defEmpty')}</p>
          ) : (
            <div className="col" style={{ gap: 6 }}>
              {defects.map(d => (
                <div key={d.id} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8, display: 'grid', gap: 6 }}>
                  <div className="row" style={{ gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
                    <Badge tone={severityTone(d.severity)} dot>{tt(`objects.dev.defSeverity.${d.severity}`)}</Badge>
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      {d.photoCount > 0 && <span className="row faint" style={{ gap: 3, fontSize: 11 }}><Camera size={11} />{d.photoCount}</span>}
                      <Select
                        size="sm"
                        disabled={!canWrite}
                        value={d.status}
                        onValueChange={v => void defectApi.update(d.id, { status: v as DefectStatus }).catch(e => toast.error(errorMessage(e)))}
                        options={DEFECT_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.defStatus.${s}`) }))}
                      />
                    </div>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{d.title}</div>
                  {d.roomLabel && <span className="faint" style={{ fontSize: 11 }}>{d.roomLabel}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {addingDefect && (
        <DefectDialog
          objectId={objectId}
          initialUnitId={unit.id}
          onClose={() => setAddingDefect(false)}
        />
      )}
    </EntityDrawer>
  );
}
