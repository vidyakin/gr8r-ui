/* Settings → Departments: обёртка экрана подразделений с данными (TanStack Query, участники воркспейса). Само представление —
   app/departments/DepartmentsView.tsx. Справочник читают все, правят admin и owner. */
import * as React from 'react';
import { Switch, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { useWorkspace } from '../data/store';
import { useDepartments, useDepartmentsApi } from '../departments/data';
import { DepartmentsView } from '../departments/DepartmentsView';
import { useDocsApi, useInventorySettings, useOrganizations } from '../docs/data';
import { SettingsHead, SRow } from './parts';

export function DepartmentsSection({ title }: { title: string }) {
  const t = useT();
  const isAdmin = useIsAdmin();
  const api = useDepartmentsApi();
  const docsApi = useDocsApi();
  const departments = useDepartments();
  const settings = useInventorySettings();
  const orgs = useOrganizations();
  const { data: ws } = useWorkspace();
  const members = React.useMemo(() => ws.members.filter(m => m.status === 'active').map(m => ({ id: m.id, name: m.name })), [ws.members]);
  const organizations = React.useMemo(() => (orgs.data ?? []).filter(o => !o.archivedAt).map(o => ({ id: o.id, name: o.name })), [orgs.data]);
  const toggleAccounting = async (checked: boolean) => {
    const r = await docsApi('PATCH', '/stock/settings', { useDepartmentsInAccounting: checked });
    if (!r) return;
    void settings.refetch();
    toast(checked ? 'Учёт по подразделениям включён' : 'Учёт по подразделениям отключён');
  };
  return (
    <>
      <SettingsHead title={title} lead={t('departments.settings.lead')} />
      <div className="sblock" style={{ marginBottom: 16 }}>
        <SRow
          t="Учёт по подразделениям и филиалам (ЦФО)"
          d="Добавляет выбор подразделения в документах, складах, кассах и отчётах (ДДС, OLAP). Выключите для простой работы без филиалов."
        >
          <Switch
            checked={settings.data?.useDepartmentsInAccounting ?? false}
            disabled={!isAdmin}
            aria-label="Учёт по подразделениям и филиалам (ЦФО)"
            onChange={e => void toggleAccounting(e.target.checked)}
          />
        </SRow>
      </div>
      <DepartmentsView
        title={title}
        departments={departments.data ?? []}
        members={members}
        organizations={organizations}
        isAdmin={isAdmin}
        pending={departments.isPending}
        onSave={async (id, body) => !!(await api(id ? 'PATCH' : 'POST', id ? `/departments/${id}` : '/departments', body))}
        onDelete={async id => !!(await api('DELETE', `/departments/${id}`))}
        onSetMember={async (memberId, departmentId) => !!(await api('PUT', `/departments/by-member/${memberId}`, { departmentId }))}
      />
    </>
  );
}
