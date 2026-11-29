import { Button } from '@/components/ui';
import { hasKey, useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import type { AgentMessage } from './data';

type FieldValue = NonNullable<AgentMessage['plan']>[number]['fields'][string];

function PlanFields({ fields }: { fields: Record<string, FieldValue> }) {
  const t = useT();
  return (
    <dl className="grid gap-1">
      {Object.entries(fields).map(([name, value]) => {
        const key = `aiAgent.fields.${name}`;
        return (
          <div key={name}>
            <dt className="text-sm font-medium">{hasKey(key) ? t(key) : name}</dt>
            <dd className="break-words whitespace-pre-wrap"><PlanValue value={value} /></dd>
          </div>
        );
      })}
    </dl>
  );
}

function PlanValue({ value }: { value: FieldValue }) {
  const t = useT();
  if (value === null) return t('aiAgent.clearField');
  if (typeof value === 'number') return fmtNumber(value);
  if (typeof value === 'boolean') return value ? t('aiAgent.yes') : t('aiAgent.no');
  if (Array.isArray(value)) {
    return <ol className="list-decimal space-y-2 pl-5">{value.map((item, i) => <li key={i}><PlanValue value={item} /></li>)}</ol>;
  }
  if (typeof value === 'object') return <PlanFields fields={value} />;
  const valueKey = `aiAgent.values.${value}`;
  return hasKey(valueKey) ? t(valueKey) : value;
}

export function AgentPlan({ message, disabled, onConfirm }: { message: AgentMessage; disabled: boolean; onConfirm: () => void }) {
  const t = useT();
  if (!message.plan) return null;
  return (
    <section className="grid gap-3 rounded-md border border-border p-3">
      <h3 className="font-semibold">{t('aiAgent.plan')}</h3>
      <ol className="list-decimal space-y-3 pl-5">
        {message.plan.map(({ action, recordId, recordLabel, fields }, i) => (
          <li key={i}>
            <div className="font-medium">{t(`aiAgent.actions.${action}`)}</div>
            {recordId && <div className="muted break-words">{recordLabel || recordId}</div>}
            {action === 'post_document' && <p className="muted">{t('aiAgent.postEffects')}</p>}
            <PlanFields fields={fields} />
          </li>
        ))}
      </ol>
      {message.confirmedAt ? <p role="status">{t('aiAgent.applied')}</p>
        : message.discardedAt ? <p className="muted">{t('aiAgent.discarded')}</p>
          : <Button type="button" disabled={disabled} onClick={onConfirm}>{t('aiAgent.confirm')}</Button>}
    </section>
  );
}
