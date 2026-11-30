import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { Link } from 'react-router';
import { aiArtifactNote, type AiEmployeeArtifactDecision, type AiEmployeeArtifactResult } from '@erp/shared';
import { Alert, Button, ConfirmDialog, EmptyState, Field, Select, Skeleton, toast } from '@/components/ui';
import { Panel } from '@/components/erp/panel';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { errorMessage } from '../data/api';
import { KbNoteEditor } from '../kb/KbNoteEditor';
import { getFolderPath } from '../kb/data';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { aiKey } from './data';
import { TextVersionDiff } from './TextVersionDiff';

export interface EmployeeArtifact {
  id: string;
  rootId: string;
  title: string;
  kind: 'tz' | 'protocol' | 'tasks_proposal' | 'client_reply' | 'analysis';
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected';
  contentMd: string;
  structuredJson: AiEmployeeArtifactResult;
  projectId: string | null;
  kbItemId: string | null;
  kbItemVersion: number | null;
  targetFolderId: string | null;
  createdTaskIds: string[];
  versionNum: number;
}
interface ArtifactView {
  items: EmployeeArtifact[];
  folders: { id: string; name: string; parentId: string | null }[];
}

export const employeeArtifactsKey = (ws: string, id: string) => [...aiKey(ws, 'artifacts'), id] as const;

function ArtifactBody({ artifact, versions, folders, writable, revise, decide }: {
  artifact: EmployeeArtifact;
  versions: EmployeeArtifact[];
  folders: ArtifactView['folders'];
  writable: boolean;
  revise: () => void;
  decide: (decision: AiEmployeeArtifactDecision) => void;
}) {
  const t = useT();
  const admin = useIsAdmin();
  const previous = versions.find(entry => entry.versionNum === artifact.versionNum - 1);
  const latest = !versions.some(entry => entry.versionNum > artifact.versionNum);
  const [compare, setCompare] = useState(false);
  const [folderId, setFolderId] = useState(artifact.targetFolderId ?? '');
  const [confirmation, setConfirmation] = useState<AiEmployeeArtifactDecision>();
  const folderOptions = folders.map(folder => {
    const path = getFolderPath(folders, folder.id);
    return { value: folder.id, label: path.map(entry => entry.name).join(' / ') };
  });
  const publishedBefore = versions.find(entry => entry.versionNum < artifact.versionNum && entry.kbItemVersion != null);
  const target = publishedBefore?.targetFolderId ?? folderId;
  const canDecide = writable && latest && artifact.status !== 'rejected';
  return (
    <div className="grid gap-3">
      <p>{t(`aiEmployees.artifactStates.${artifact.status}`)} · {t(`aiEmployees.outputKinds.${artifact.kind}`)}</p>
      {previous && (
        <Button size="sm" variant="ghost" onClick={() => setCompare(value => !value)}>
          {compare ? t('aiEmployees.previewArtifact') : t('aiEmployees.compareArtifacts', { before: previous.versionNum, after: artifact.versionNum })}
        </Button>
      )}
      {compare && previous
        ? <TextVersionDiff before={previous.contentMd} after={artifact.contentMd} />
        : <KbNoteEditor initialContent={aiArtifactNote(artifact.contentMd)} editable={false} onChange={() => {}} />}
      {artifact.structuredJson.tasks.length > 0 && (
        <section>
          <h3>{t('aiEmployees.outputKinds.tasks_proposal')}</h3>
          <ol className="ml-4 list-decimal">
            {artifact.structuredJson.tasks.map((task, index) => (
              <li key={index}><strong>{task.title}</strong>{task.description && <p className="whitespace-pre-wrap">{task.description}</p>}</li>
            ))}
          </ol>
        </section>
      )}
      {artifact.kbItemId && <Link to={'/documents?item=' + artifact.kbItemId + (artifact.targetFolderId ? '&folder=' + artifact.targetFolderId : '')}>{t('aiEmployees.openDocument')}</Link>}
      {artifact.createdTaskIds.length > 0 && <p>{t('aiEmployees.createdTasks', { count: artifact.createdTaskIds.length })}</p>}
      {writable && latest && <Button size="sm" variant="ghost" onClick={revise}>{t('aiEmployees.reviseArtifact')}</Button>}
      {canDecide && artifact.status === 'draft' && <Button size="sm" onClick={() => decide({ action: 'submit' })}>{t('aiEmployees.submitArtifact')}</Button>}
      {canDecide && admin && (
        <>
          {artifact.status !== 'approved' && <Button size="sm" onClick={() => setConfirmation({ action: 'approve' })}>{t('aiEmployees.approveArtifact')}</Button>}
          {artifact.kbItemVersion === null && folders.length > 0 && (
            <div className="grid gap-2">
              <Field label={t('aiEmployees.targetFolder')}>{props => (
                <Select {...props} value={target} disabled={!!publishedBefore}
                  placeholder={t('aiEmployees.chooseFolder')} options={folderOptions} onValueChange={setFolderId} />
              )}</Field>
              <Button size="sm" disabled={!folderOptions.some(option => option.value === target)}
                onClick={() => setConfirmation({ action: 'save_document', folderId: target })}>{t('aiEmployees.publishDocument')}</Button>
            </div>
          )}
          {artifact.projectId && artifact.structuredJson.tasks.length > 0 && artifact.createdTaskIds.length === 0 && (
            <Button size="sm" onClick={() => setConfirmation({ action: 'create_tasks' })}>{t('aiEmployees.publishTasks')}</Button>
          )}
          {artifact.status !== 'approved' && <Button size="sm" variant="ghost" onClick={() => setConfirmation({ action: 'reject' })}>{t('aiEmployees.rejectArtifact')}</Button>}
        </>
      )}
      <ConfirmDialog open={!!confirmation} onOpenChange={open => { if (!open) setConfirmation(undefined); }}
        title={confirmation ? t(`aiEmployees.artifactConfirm.${confirmation.action}`) : t('aiEmployees.confirm')}
        cancelLabel={t('common.cancel')} confirmLabel={t('aiEmployees.confirm')}
        onConfirm={() => { if (confirmation) decide(confirmation); }} />
    </div>
  );
}

export function EmployeeArtifacts({ id, writable, revise }: {
  id: string; writable: boolean; revise: (artifact: EmployeeArtifact) => void;
}) {
  const t = useT();
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const qc = useQueryClient();
  const queryKey = employeeArtifactsKey(ws, id);
  const path = '/ai-employees/' + id + '/artifacts';
  const query = useQuery({ queryKey, enabled: ready, queryFn: () => call<ArtifactView>(ws, 'GET', path) });
  const [chosen, setChosen] = useState<string>();
  const rows = query.data?.items ?? [];
  const artifact = rows.find(row => row.id === chosen) ?? rows[0];
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: AiEmployeeArtifactDecision }) =>
      call(ws, 'POST', path + '/' + id + '/decision', decision),
    onSuccess: () => { void qc.invalidateQueries({ queryKey }); },
    onError: error => toast.error(errorMessage(error)),
  });
  return (
    <Panel title={t('aiEmployees.artifacts')}>
      <div className="grid gap-3 p-3">
        {query.isPending ? <Skeleton w="100%" h={55} /> : query.isError ? <Alert tone="warn">{errorMessage(query.error)}</Alert> : !artifact ? (
          <EmptyState icon={<FileText size={20} />} title={t('aiEmployees.noArtifacts')} />
        ) : (
          <>
            <Field label={t('aiEmployees.artifactVersion')}>{props => (
              <Select {...props} value={artifact.id} onValueChange={setChosen}
                options={rows.map(row => ({ value: row.id, label: row.title + ' · ' + t('aiEmployees.versionNumber', { number: row.versionNum }) }))} />
            )}</Field>
            <ArtifactBody key={artifact.id} artifact={artifact} versions={rows.filter(row => row.rootId === artifact.rootId)}
              folders={query.data?.folders ?? []} writable={writable && !decide.isPending} revise={() => { revise(artifact); setChosen(undefined); }}
              decide={decision => decide.mutate({ id: artifact.id, decision })} />
          </>
        )}
      </div>
    </Panel>
  );
}
