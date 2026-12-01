/* Метки PLM Exchange: статус пакета, правило автоматического сопоставления и тип изменения строки спецификации.
   Вынесены отдельно: их используют три вкладки раздела, а тест рендерит их без провайдеров данных —
   проверяется, что у каждого статуса и правила есть перевод во всех языках (а не ключ словаря на экране). */
import { Badge } from '@/components/ui';
import { useT } from '@/i18n';
import type { PlmBatchStatus, PlmMatchedRule } from './plm-data';

/** Цвет статуса по смыслу: ждёт решения — акцент, применён — зелёный, отклонён — серый, ошибка — красный */
const STATUS_TONE: Record<PlmBatchStatus, 'gray' | 'accent' | 'green' | 'red'> = {
  pending: 'accent',
  applied: 'green',
  rejected: 'gray',
  error: 'red',
};

export function PlmStatusBadge({ status }: { status: PlmBatchStatus }) {
  const t = useT();
  return <Badge tone={STATUS_TONE[status] ?? 'gray'} dot>{t(`plm.status.${status}` as 'plm.status.pending')}</Badge>;
}

/** Правило, по которому позиция нашлась в ERP: связь PLM, код, артикул, наименование или ничего */
const RULE_TONE: Record<PlmMatchedRule, 'violet' | 'green' | 'gray' | 'amber'> = {
  plm_link: 'violet',
  code: 'green',
  sku: 'green',
  name: 'gray',
  none: 'amber',
};

export function PlmMatchRuleBadge({ rule }: { rule: PlmMatchedRule }) {
  const t = useT();
  return <Badge tone={RULE_TONE[rule] ?? 'gray'}>{t(`plm.detail.matchRule.${rule}` as 'plm.detail.matchRule.code')}</Badge>;
}

export type PlmLineChange = 'added' | 'changed' | 'removed';

const CHANGE_TONE: Record<PlmLineChange, 'green' | 'amber' | 'red'> = { added: 'green', changed: 'amber', removed: 'red' };

export function PlmChangeBadge({ change }: { change: PlmLineChange }) {
  const t = useT();
  return <Badge tone={CHANGE_TONE[change]}>{t(`plm.detail.change.${change}` as 'plm.detail.change.added')}</Badge>;
}
