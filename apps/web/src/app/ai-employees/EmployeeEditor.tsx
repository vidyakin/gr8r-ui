import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AI_EMPLOYEE_OUTPUTS, aiEmployeeCreate, aiEmployeeDetails, aiEmployeeVersionInput } from '@erp/shared';
import { Alert, Button, ConfirmDialog, Dialog, DialogContent, Field, Input, Select, Switch, Textarea, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime } from '@/i18n/format';
import { useCompanies } from '../catalog/data';
import { errorMessage } from '../data/api';
import { visibleProjects } from '../data/selectors';
import { useWorkspace } from '../data/store';
import { useDepartments } from '../departments/data';
import { getFolderPath, useKbTree, type KbFolder } from '../kb/data';
import { call, useWsId } from '../meta/data';
import { aiKey, useAiProviders, useEmployeeVersions, type AiEmployeeConfig, type AiEmployeeVersion } from './data';

import { EmployeeSamples } from './EmployeeSamples';

const none = 'none';

function Fields({ employee, busy, submit }: {
  employee: AiEmployeeConfig | null; busy: boolean; submit: (input: unknown) => void;
}) {
  const t = useT();
  const { models } = useAiProviders(true);
  const { data } = useWorkspace();
  const companies = useCompanies();
  const departments = useDepartments();
  const kb = useKbTree();
  const [form, setForm] = useState(() => ({
    name: employee?.name ?? '', roleTitle: employee?.roleTitle ?? '', avatar: employee?.avatar ?? '',
    modelProfileId: employee?.modelProfileId ?? '', companyId: employee?.companyId ?? null,
    projectId: employee?.projectId ?? null, isActive: employee?.isActive ?? true,
    departmentIds: employee?.departmentIds ?? [], kbFolderIds: employee?.kbFolderIds ?? [],
  }));
  const [systemPrompt, setSystemPrompt] = useState('');
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm(current => ({ ...current, [key]: value }));
  const input = employee ? aiEmployeeDetails.safeParse(form) : aiEmployeeCreate.safeParse({ ...form, version: { systemPrompt } });
  const folders = kb.data?.folders ?? [];
  const scopeError = [models, companies, departments, kb].find(query => query.isError)?.error;
  const toggle = (key: 'departmentIds' | 'kbFolderIds', id: string, checked: boolean) =>
    set(key, checked ? [...form[key], id] : form[key].filter(entry => entry !== id));
  const folderIds = new Set(folders.map(folder => folder.id));
  const childrenOf = (parentId: string | null) => folders.filter(folder =>
    parentId === null ? !folder.parentId || !folderIds.has(folder.parentId) : folder.parentId === parentId);
  const renderFolder = (folder: KbFolder, seen: ReadonlySet<string>): ReactNode => {
    if (seen.has(folder.id)) return null;
    const next = new Set([...seen, folder.id]);
    const children = childrenOf(folder.id);
    return (
      <li key={folder.id}>
        <label className="flex gap-2 items-center">
          <input type="checkbox" checked={form.kbFolderIds.includes(folder.id)} onChange={event => toggle('kbFolderIds', folder.id, event.target.checked)} />
          {folder.name}
        </label>
        {children.length > 0 && <ul className="ml-4">{children.map(child => renderFolder(child, next))}</ul>}
      </li>
    );
  };

  return (
    <form className="grid gap-3" onSubmit={event => { event.preventDefault(); if (input.success) submit(input.data); }}>
      {scopeError && <Alert tone="warn">{errorMessage(scopeError)}</Alert>}
      {(['name', 'roleTitle', 'avatar'] as const).map(key => (
        <Field key={key} label={t(`aiEmployees.${key}`)}>{props => (
          <Input {...props} value={form[key]} onChange={event => set(key, event.target.value)} required={key !== 'avatar'} />
        )}</Field>
      ))}
      <Field label={t('aiEmployees.models')}>{props => (
        <Select {...props} value={form.modelProfileId} onValueChange={value => set('modelProfileId', value)}
          options={(models.data ?? []).map(model => ({ value: model.id, label: model.name }))} placeholder={t('aiEmployees.chooseModel')} />
      )}</Field>
      {([
        { key: 'companyId', rows: companies.data ?? [], label: t('aiEmployees.company') },
        { key: 'projectId', rows: visibleProjects(data), label: t('aiEmployees.project') },
      ] as const).map(({ key, rows, label }) => (
        <Field key={key} label={label}>{props => (
          <Select {...props} disabled={!!employee?.clientTeamId} value={form[key] ?? none} onValueChange={value => set(key, value === none ? null : value)}
            options={[{ value: none, label: t('aiEmployees.noSelection') }, ...rows.map(row => ({ value: row.id, label: row.name }))]} />
        )}</Field>
      ))}
      <fieldset>
        <legend>{t('aiEmployees.folders')}</legend>
        <ul>{childrenOf(null).map(folder => renderFolder(folder, new Set()))}</ul>
        {form.kbFolderIds.filter(id => !folderIds.has(id)).map(id => (
          <label key={id} className="flex gap-2 items-center">
            <input type="checkbox" checked onChange={() => toggle('kbFolderIds', id, false)} />
            {getFolderPath(folders, id).at(-1)?.name ?? id}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t('aiEmployees.departments')}</legend>
        <p>{t('aiEmployees.departmentsHint')}</p>
        {(departments.data ?? []).map(department => (
          <label key={department.id} className="flex gap-2 items-center">
            <input type="checkbox" checked={form.departmentIds.includes(department.id)} onChange={event => toggle('departmentIds', department.id, event.target.checked)} />
            {department.name}
          </label>
        ))}
      </fieldset>
      <label className="flex gap-2 items-center"><Switch checked={form.isActive} onChange={event => set('isActive', event.target.checked)} />{t('aiEmployees.active')}</label>
      {employee === null && (
        <Field label={t('aiEmployees.instruction')}>{props => <Textarea {...props} rows={5} required value={systemPrompt} onChange={event => setSystemPrompt(event.target.value)} />}</Field>
      )}
      <Button type="submit" disabled={!input.success || busy || !!scopeError}>{t('common.save')}</Button>
    </form>
  );
}

function Versions({ employee, write }: { employee: AiEmployeeConfig; write: boolean }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const versions = useEmployeeVersions(employee.id);
  const current = versions.data?.find(entry => entry.id === employee.currentVersionId);
  const [draft, setDraft] = useState<AiEmployeeVersion | null>(null);
  const shown = draft ?? current;
  const save = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => call(ws, 'POST', '/ai-employees/' + employee.id + '/versions' + path, body),
    onSuccess: () => { setDraft(null); void qc.invalidateQueries({ queryKey: aiKey(ws) }); },
    onError: error => toast.error(errorMessage(error)),
  });
  const input = aiEmployeeVersionInput.safeParse(shown);
  return (
    <section className="grid gap-3">
      <h3>{t('aiEmployees.versions')}</h3>
      {versions.isError && <Alert tone="warn">{errorMessage(versions.error)}</Alert>}
      {shown && <>
        <Field label={t('aiEmployees.instruction')}>{props => (
          <Textarea {...props} rows={6} value={shown.systemPrompt} readOnly={!write}
            onChange={event => setDraft({ ...shown, systemPrompt: event.target.value })} />
        )}</Field>
        <Field label={t('aiEmployees.output')}>{props => (
          <Select {...props} value={shown.outputSchemaKind} disabled={!write}
            options={AI_EMPLOYEE_OUTPUTS.map(value => ({ value, label: t(`aiEmployees.outputKinds.${value}`) }))}
            onValueChange={value => {
              const kind = AI_EMPLOYEE_OUTPUTS.find(entry => entry === value);
              if (kind) setDraft({ ...shown, outputSchemaKind: kind });
            }} />
        )}</Field>
        {write && <Button disabled={!input.success || !draft || save.isPending} onClick={() => {
          if (input.success) save.mutate({ path: '', body: input.data });
        }}>{t('aiEmployees.saveVersion')}</Button>}
      </>}
      {versions.data?.map(version => (
        <div key={version.id} className="flex flex-wrap gap-2 items-center">
          <Button variant="ghost" onClick={() => setDraft(version)}>{t('aiEmployees.versionNumber', { number: version.versionNum })}</Button>
          <span>{fmtDateTime(version.createdAt)}</span>
          {version.id === employee.currentVersionId ? <span>{t('aiEmployees.currentVersion')}</span> : write && (
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ path: '/' + version.id + '/activate' })}>{t('aiEmployees.activateVersion')}</Button>
          )}
        </div>
      ))}
    </section>
  );
}

export function EmployeeEditor({ employee, write, close }: {
  employee: AiEmployeeConfig | null; write: boolean; close: () => void;
}) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [tab, setTab] = useState<'details' | 'versions' | 'samples'>(write ? 'details' : 'versions');
  const save = useMutation({
    mutationFn: ({ method, body }: { method: string; body?: unknown }) =>
      call(ws, method, '/ai-employees' + (employee ? '/' + employee.id : ''), body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: aiKey(ws) }); close(); },
    onError: error => toast.error(errorMessage(error)),
  });
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent title={employee?.name ?? t('aiEmployees.addEmployee')} size="lg">
        {employee && (
          <div className="flex gap-2 mb-3">
            {write && <Button variant={tab === 'details' ? 'primary' : 'ghost'} onClick={() => setTab('details')}>{t('aiEmployees.details')}</Button>}
            <Button variant={tab === 'versions' ? 'primary' : 'ghost'} onClick={() => setTab('versions')}>{t('aiEmployees.versions')}</Button>
            <Button variant={tab === 'samples' ? 'primary' : 'ghost'} onClick={() => setTab('samples')}>{t('aiEmployees.samplesAndTest')}</Button>
          </div>
        )}
        {employee && tab === 'samples' ? <EmployeeSamples id={employee.id} write={write} /> : employee && (!write || tab === 'versions') ? <Versions employee={employee} write={write} /> : (
          <Fields employee={employee} busy={save.isPending} submit={body => save.mutate({ method: employee ? 'PUT' : 'POST', body })} />
        )}
        {employee && write && tab === 'details' && <Button className="mt-3" variant="ghost" onClick={() => setConfirm(true)}>{t('aiEmployees.archive')}</Button>}
        <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('aiEmployees.archive')}
          description={t('aiEmployees.archiveEmployeeConfirm')} danger confirmLabel={t('aiEmployees.archive')} cancelLabel={t('common.cancel')}
          onConfirm={() => save.mutate({ method: 'DELETE' })} />
      </DialogContent>
    </Dialog>
  );
}
