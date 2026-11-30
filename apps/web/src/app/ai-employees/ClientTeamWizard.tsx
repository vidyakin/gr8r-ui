import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AI_EMPLOYEE_TEMPLATES, AI_EMPLOYEE_TEMPLATE_KEYS, aiEmployeeBootstrap, type AiEmployeeTemplateKey } from '@erp/shared';
import { Alert, Button, Checkbox, Dialog, DialogContent, Field, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { getLocale } from '@/i18n/locale';
import { useCompanies } from '../catalog/data';
import { errorMessage } from '../data/api';
import { visibleProjects } from '../data/selectors';
import { useWorkspace } from '../data/store';
import { call } from '../meta/data';
import { aiKey, useAiProviders } from './data';

export function ClientTeamWizard({ defaults, close, pick }: {
  defaults?: { companyId?: string; projectId?: string };
  close: () => void;
  pick: (id: string) => void;
}) {
  const t = useT();
  const locale = getLocale();
  const { ws, models } = useAiProviders(true);
  const companies = useCompanies();
  const { data } = useWorkspace();
  const qc = useQueryClient();
  const [companyId, setCompanyId] = useState(defaults?.companyId ?? '');
  const [projectId, setProjectId] = useState(defaults?.projectId ?? '');
  const [profileId, setProfileId] = useState('');
  const [roles, setRoles] = useState<AiEmployeeTemplateKey[]>(['implementation_consultant', 'solution_architect', 'plm_analyst']);
  const draft = aiEmployeeBootstrap.safeParse({
    companyId, projectId: projectId || null, modelProfileId: profileId, locale, roles,
  });
  const create = useMutation({
    mutationFn: (body: unknown) => call<{ employeeIds: string[] }>(ws, 'POST', '/ai-employees/bootstrap-client-team', body),
    onSuccess: response => {
      void qc.invalidateQueries({ queryKey: aiKey(ws) });
      if (response.employeeIds[0]) pick(response.employeeIds[0]);
      close();
    },
    onError: error => toast.error(errorMessage(error)),
  });
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent title={t('aiEmployees.bootstrap')} description={t('aiEmployees.bootstrapHint')} size="lg">
        {(companies.isError || models.isError) && <Alert tone="warn">{errorMessage(companies.error ?? models.error)}</Alert>}
        {companies.isPending || models.isPending ? <Skeleton w="100%" h={80} /> : (
          <form className="grid gap-3" onSubmit={event => { event.preventDefault(); if (draft.success) create.mutate(draft.data); }}>
            <Field label={t('aiEmployees.company')}>{props => (
              <Select {...props} value={companyId} disabled={!!defaults?.companyId} onValueChange={setCompanyId} placeholder={t('aiEmployees.noSelection')}
                options={(companies.data ?? []).map(company => ({ value: company.id, label: company.name }))} />
            )}</Field>
            <Field label={t('aiEmployees.project')}>{props => (
              <Select {...props} value={projectId || 'none'} disabled={!!defaults?.projectId} onValueChange={value => setProjectId(value === 'none' ? '' : value)}
                options={[{ value: 'none', label: t('aiEmployees.noSelection') }, ...visibleProjects(data).map(project => ({ value: project.id, label: project.name }))]} />
            )}</Field>
            <Field label={t('aiEmployees.models')}>{props => (
              <Select {...props} value={profileId} onValueChange={setProfileId} placeholder={t('aiEmployees.chooseModel')}
                options={(models.data ?? []).map(model => ({ value: model.id, label: model.name }))} />
            )}</Field>
            {!models.data?.length && <Link to="/settings/ai-providers">{t('settings.nav.items.aiProviders')}</Link>}
            <fieldset className="grid gap-2">
              <legend>{t('aiEmployees.teamRoles')}</legend>
              {AI_EMPLOYEE_TEMPLATE_KEYS.map(role => (
                <label key={role} className="flex items-center gap-2">
                  <Checkbox checked={roles.includes(role)} onChange={event => setRoles(current => event.target.checked ? [...current, role] : current.filter(entry => entry !== role))} />
                  {AI_EMPLOYEE_TEMPLATES[role][locale].title}
                </label>
              ))}
            </fieldset>
            <div className="flex gap-2">
              <Button type="submit" disabled={!draft.success || create.isPending}>{t('aiEmployees.createTeam')}</Button>
              <Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
