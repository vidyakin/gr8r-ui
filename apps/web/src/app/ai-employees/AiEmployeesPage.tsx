import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/ui';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';

export function AiEmployeesPage() {
  const t = useT();
  const isAdmin = useIsAdmin();
  return (
    <EmptyState title={t('sections.ai_employees')}>
      {isAdmin && <Link to="/settings/ai-providers">{t('settings.nav.items.aiProviders')}</Link>}
    </EmptyState>
  );
}
