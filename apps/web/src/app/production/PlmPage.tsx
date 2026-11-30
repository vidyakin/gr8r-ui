import { Link } from 'react-router';
import { Button } from '@/components/ui';
import { useT } from '@/i18n';

export function PlmPage() {
  const t = useT();
  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>{t('sections.plm')}</h1>
          <p>{t('production.plm.lead')}</p>
        </div>
        <div className="acts">
          <Button asChild>
            <Link to="/production">{t('production.plm.openItems')}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
