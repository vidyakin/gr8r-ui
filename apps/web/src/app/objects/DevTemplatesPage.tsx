/* Справочник «Шаблоны отделки» (модуль development, задача 1536): этапы работ и пакеты отделки. */
import * as React from 'react';
import { Layers, Plus, Trash2 } from 'lucide-react';
import { Button, EmptyState, Field, Input, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { DocTabs } from '../docs/doc-tabs';
import { useCanWrite } from '../meta/custom-fields';
import { useFinishPackages, useFinishStages, useFinishTemplateApi } from './templates-data';
import { PackageItemsEditor } from './PackageItemsEditor';

export function DevTemplatesPage() {
  const tt = useT();
  const canWrite = useCanWrite();
  const stages = useFinishStages();
  const packages = useFinishPackages();
  const api = useFinishTemplateApi();

  const [stageCode, setStageCode] = React.useState('');
  const [stageName, setStageName] = React.useState('');
  const [stageOrder, setStageOrder] = React.useState('10');

  const [pkgCode, setPkgCode] = React.useState('');
  const [pkgName, setPkgName] = React.useState('');
  const [pkgDesc, setPkgDesc] = React.useState('');
  const [selectedPkgId, setSelectedPkgId] = React.useState<string | null>(null);

  const stageRows = stages.data ?? [];
  const pkgRows = packages.data ?? [];
  const activePkgId = (selectedPkgId && pkgRows.some(p => p.id === selectedPkgId) ? selectedPkgId : pkgRows[0]?.id) ?? null;

  const addStage = async () => {
    if (!stageCode.trim() || !stageName.trim()) return;
    try {
      await api.createStage({ code: stageCode.trim(), name: stageName.trim(), sortOrder: Number(stageOrder) || 0 });
      setStageCode('');
      setStageName('');
      setStageOrder(String((stageRows.length + 2) * 10));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const addPackage = async () => {
    if (!pkgCode.trim() || !pkgName.trim()) return;
    try {
      const created = await api.createPackage({ code: pkgCode.trim(), name: pkgName.trim(), description: pkgDesc.trim() });
      setPkgCode('');
      setPkgName('');
      setPkgDesc('');
      setSelectedPkgId(created.id);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>{tt('objects.dev.tplTitle')}</h1>
          <p>{tt('objects.dev.tplSubtitle')}</p>
        </div>
      </div>

      <DocTabs
        label={tt('objects.dev.tplTitle')}
        tabs={[
          {
            id: 'packages',
            label: tt('objects.dev.tabPackages'),
            count: pkgRows.length,
            content: (
              <div className="col" style={{ gap: 16, paddingTop: 12 }}>
                {canWrite && (
                  <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <Field label={tt('objects.dev.pkgCode')}>{p => <Input {...p} style={{ width: 120 }} value={pkgCode} onChange={e => setPkgCode(e.target.value)} />}</Field>
                    <Field label={tt('objects.dev.pkgName')}>{p => <Input {...p} style={{ width: 220 }} value={pkgName} onChange={e => setPkgName(e.target.value)} />}</Field>
                    <Field label={tt('objects.dev.pkgDesc')}>{p => <Input {...p} style={{ width: 260 }} value={pkgDesc} onChange={e => setPkgDesc(e.target.value)} />}</Field>
                    <Button variant="primary" onClick={() => void addPackage()}>
                      <Plus size={14} />
                      {tt('objects.dev.pkgNew')}
                    </Button>
                  </div>
                )}
                {packages.isPending ? (
                  <Skeleton w="100%" h={40} />
                ) : !pkgRows.length ? (
                  <EmptyState icon={<Layers size={20} />} title={tt('objects.dev.pkgEmpty')} />
                ) : (
                  <div className="col" style={{ gap: 14 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      {pkgRows.map(p => (
                        <Button
                          key={p.id}
                          size="sm"
                          variant={p.id === activePkgId ? 'primary' : 'secondary'}
                          onClick={() => setSelectedPkgId(p.id)}
                        >
                          <span className="mono">{p.code}</span> · {p.name}
                        </Button>
                      ))}
                    </div>
                    {activePkgId && (
                      <PackageItemsEditor
                        packageId={activePkgId}
                        stages={stageRows}
                        canWrite={canWrite}
                        onSave={api.saveItems}
                      />
                    )}
                  </div>
                )}
              </div>
            ),
          },
          {
            id: 'stages',
            label: tt('objects.dev.tabStages'),
            count: stageRows.length,
            content: (
              <div className="col" style={{ gap: 12, paddingTop: 12 }}>
                {canWrite && (
                  <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <Field label={tt('objects.dev.stageCode')}>{p => <Input {...p} style={{ width: 120 }} value={stageCode} onChange={e => setStageCode(e.target.value)} />}</Field>
                    <Field label={tt('objects.dev.stageName')}>{p => <Input {...p} style={{ width: 260 }} value={stageName} onChange={e => setStageName(e.target.value)} />}</Field>
                    <Field label={tt('objects.dev.stageOrder')}>{p => <Input {...p} type="number" style={{ width: 90 }} value={stageOrder} onChange={e => setStageOrder(e.target.value)} />}</Field>
                    <Button variant="primary" onClick={() => void addStage()}>
                      <Plus size={14} />
                      {tt('objects.dev.stageNew')}
                    </Button>
                  </div>
                )}
                {stages.isPending ? (
                  <Skeleton w="100%" h={40} />
                ) : !stageRows.length ? (
                  <EmptyState icon={<Layers size={20} />} title={tt('objects.dev.stageEmpty')} />
                ) : (
                  <div className="table-wrap">
                    <table className="dtbl">
                      <thead>
                        <tr>
                          <th style={{ width: 80 }}>{tt('objects.dev.stageOrder')}</th>
                          <th style={{ width: 140 }}>{tt('objects.dev.stageCode')}</th>
                          <th>{tt('objects.dev.stageName')}</th>
                          {canWrite && <th style={{ width: 44 }} />}
                        </tr>
                      </thead>
                      <tbody>
                        {stageRows.map(s => (
                          <tr key={s.id}>
                            <td className="num">{s.sortOrder}</td>
                            <td className="mono">{s.code}</td>
                            <td>{s.name}</td>
                            {canWrite && (
                              <td>
                                <Button size="sm" variant="ghost" onClick={() => void api.deleteStage(s.id).catch(e => toast.error(errorMessage(e)))}>
                                  <Trash2 size={13} />
                                </Button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
