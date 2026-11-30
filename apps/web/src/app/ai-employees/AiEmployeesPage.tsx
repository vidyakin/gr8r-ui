import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, EmptyState, Field, Skeleton, Textarea, toast } from '@/components/ui';
import { Panel } from '@/components/erp/panel';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { useLicense, useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { aiKey, useAiClientKnowledge, useAiEmployees, type AiEmployee, type AiEmployeeConfig, type EmployeeChatMessage, type EmployeeChatReply } from './data';
import { EmployeeArtifacts, employeeArtifactsKey, type EmployeeArtifact } from './EmployeeArtifacts';
import { ClientTeamWizard } from './ClientTeamWizard';
import { EmployeeUsage } from './EmployeeUsage';
import { EmployeeEditor } from './EmployeeEditor';

function MessageText({ message }: { message: EmployeeChatMessage }) {
  const t = useT();
  if (message.errorCode) return <Alert tone="warn">{t(`errors.${message.errorCode}` as 'errors.ai_provider_failed')}</Alert>;
  const parts: ReactNode[] = message.content.split(/(\[\d+\])/).map((part, index) => {
    if (message.role !== 'assistant') return part;
    const citation = message.citations.find(source => part === '[' + source.index + ']');
    return citation ? <Link key={index} to={'/documents?item=' + citation.itemId + (citation.folderId ? '&folder=' + citation.folderId : '')} title={citation.title}>{part}</Link> : part;
  });
  return <p className="whitespace-pre-wrap break-words">{parts}</p>;
}

export function EmployeeChat({ employee, writable }: { employee: AiEmployee; writable: boolean }) {
  const t = useT();
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const qc = useQueryClient();
  const admin = useIsAdmin();
  const [question, setQuestion] = useState('');
  const [revision, setRevision] = useState<EmployeeArtifact>();
  const [sessionId, setSessionId] = useState<string>();
  const base = '/ai-employees/' + employee.id + '/chat';
  const messages = useQuery({
    queryKey: [...aiKey(ws, 'chat'), employee.id, sessionId], enabled: ready && !!sessionId,
    queryFn: () => call<EmployeeChatMessage[]>(ws, 'GET', base + '/' + sessionId),
  });
  const send = useMutation({
    mutationFn: (prompt: string) => call<EmployeeChatReply>(ws, 'POST', base, { question: prompt, sessionId, artifactId: revision?.id }),
    onSuccess: reply => {
      setSessionId(reply.sessionId);
      setQuestion('');
      if (!reply.errorCode) setRevision(undefined);
      if (reply.artifactId) void qc.invalidateQueries({ queryKey: employeeArtifactsKey(ws, employee.id) });
      void qc.invalidateQueries({ queryKey: [...aiKey(ws, 'chat'), employee.id, reply.sessionId] });
    },
    onError: error => toast.error(errorMessage(error)),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title={employee.name} actions={sessionId && (
        <Button size="sm" variant="ghost" disabled={send.isPending}
          onClick={() => { setSessionId(undefined); setQuestion(''); setRevision(undefined); }}>{t('aiEmployees.newChat')}</Button>
      )}>
        <div className="grid gap-3">
          {!employee.canChat && <p>{t('aiEmployees.employeeUnavailable')}</p>}
          {send.isPending && <Skeleton w="100%" h={48} />}
          {messages.isError && <Alert tone="warn">{errorMessage(messages.error)}</Alert>}
          {messages.data?.map(message => (
            <div key={message.id}>
              <strong>{message.role === 'user' ? t('aiEmployees.you') : employee.name}</strong>
              <MessageText message={message} />
            </div>
          ))}
          {employee.canChat && writable && (
            <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (question.trim()) send.mutate(question.trim()); }}>
              {revision && <div className="flex items-center gap-2">
                <span>{t('aiEmployees.revising', { title: revision.title })}</span>
                <Button variant="ghost" size="sm" onClick={() => setRevision(undefined)}>{t('common.cancel')}</Button>
              </div>}
              <Field label={t('aiEmployees.question')}>{props => (
                <Textarea {...props} value={question} rows={3} required maxLength={4000} onChange={event => setQuestion(event.target.value)} />
              )}</Field>
              <Button type="submit" disabled={send.isPending || !question.trim()}>{t('aiEmployees.ask')}</Button>
            </form>
          )}
        </div>
      </Panel>
      <EmployeeArtifacts id={employee.id} writable={writable && (employee.canChat || admin)} revise={setRevision} />
    </div>
  );
}

export function AiEmployeesPage() {
  const t = useT();
  const admin = useIsAdmin();
  const [usage, setUsage] = useState(false);
  return (
    <>
      {admin && <div className="flex gap-2 px-4 pt-4">
        <Button variant={usage ? 'ghost' : 'primary'} onClick={() => setUsage(false)}>{t('sections.ai_employees')}</Button>
        <Button variant={usage ? 'primary' : 'ghost'} onClick={() => setUsage(true)}>{t('aiEmployees.expenses')}</Button>
      </div>}
      {usage && admin ? <EmployeeUsage /> : <AiEmployeeTeam />}
    </>
  );
}

export function AiEmployeeTeam({ filter }: { filter?: { companyId?: string; projectId?: string } }) {
  const t = useT();
  const isAdmin = useIsAdmin();
  const { active } = useSession();
  const canWrite = useLicense().data?.states.ai_employees.state === 'active';
  const employees = useAiEmployees(filter);
  const knowledge = useAiClientKnowledge(filter);
  const [params, setParams] = useSearchParams();
  const openWizard = params.get('createTeam') === '1';
  const showWizard = (show: boolean) => setParams(current => {
    const next = new URLSearchParams(current);
    if (show) next.set('createTeam', '1');
    else next.delete('createTeam');
    return next;
  }, { replace: true });
  const [employeeId, pickEmployee] = useState<string>();
  const [editing, setEditing] = useState<string | null>();
  const selected = employees.data?.find(employee => employee.id === employeeId);
  const editTarget = employees.data?.find(employee => employee.id === editing);
  const config: AiEmployeeConfig | null | undefined = editing === null ? null : editTarget && 'currentVersionId' in editTarget ? editTarget : undefined;
  return (
    <div className="grid gap-4 p-4">
      <Panel title={t('sections.ai_employees')} actions={isAdmin && (
        <div className="flex flex-wrap gap-2 items-center">
          <Link to="/settings/ai-providers">{t('settings.nav.items.aiProviders')}</Link>
          {canWrite && <Button size="sm" onClick={() => showWizard(true)}>{t('aiEmployees.bootstrap')}</Button>}
          {canWrite && !filter && <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>{t('aiEmployees.addEmployee')}</Button>}
        </div>
      )}>
        {employees.isPending ? <Skeleton w="100%" h={60} /> : employees.isError ? (
          <Alert tone="warn">{errorMessage(employees.error)}</Alert>
        ) : employees.data?.length ? (
          <ul className="grid gap-2">
            {employees.data.map(employee => (
              <li key={employee.id} className="flex flex-wrap gap-2 items-center">
                <Button size="sm" variant={selected?.id === employee.id ? 'primary' : 'ghost'}
                  onClick={() => pickEmployee(employee.id)}>{employee.avatar && employee.avatar + ' '}{employee.name}</Button>
                <span>{employee.roleTitle}</span>
                {isAdmin && <Button size="sm" variant="ghost" onClick={() => setEditing(employee.id)}>{t('aiEmployees.details')}</Button>}
              </li>
            ))}
          </ul>
        ) : <EmptyState icon={<Sparkles size={20} />} title={t('aiEmployees.empty')} />}
      </Panel>
      {selected && active?.role !== 'guest' && <EmployeeChat key={selected.id} employee={selected} writable={canWrite} />}
      {knowledge.isError && <Alert tone="warn">{errorMessage(knowledge.error)}</Alert>}
      {filter && !!knowledge.data?.folders.length && (
        <Panel title={t('aiEmployees.folders')}>
          <ul className="grid gap-2 p-3">
            {knowledge.data.folders.map(folder => <li key={folder.id}><Link to={'/documents?folder=' + folder.id}>{folder.name}</Link></li>)}
            {knowledge.data.docs.map(doc => <li key={doc.id}><Link to={'/documents?item=' + doc.id + (doc.folderId ? '&folder=' + doc.folderId : '')}>{doc.title}</Link></li>)}
          </ul>
        </Panel>
      )}
      {isAdmin && canWrite && openWizard && <ClientTeamWizard defaults={filter} close={() => showWizard(false)} pick={pickEmployee} />}
      {isAdmin && config !== undefined && <EmployeeEditor key={config?.id ?? 'new'} employee={config} write={canWrite} close={() => setEditing(undefined)} />}
    </div>
  );
}
