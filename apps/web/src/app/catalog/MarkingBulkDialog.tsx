import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { MarkingGroup } from '@erp/shared';
import { Alert, Button, Dialog, DialogContent, Field, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { apiFor, errorMessage, ok } from '../data/api';
import { useWsId } from '../meta/data';
import { catalogKey } from './data';

export function MarkingBulkDialog({ ids, groups, onClose }: { ids: string[]; groups: MarkingGroup[]; onClose: () => void }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [group, setGroup] = React.useState<MarkingGroup | 'off'>(groups[0] ?? 'off');
  const update = useMutation({
    mutationFn: () => ok(apiFor(ws).marking.products.bulk.$post({ json: {
      productIds: ids, markingEnabled: group !== 'off', markingGroup: group === 'off' ? undefined : group,
    } })),
    onSuccess: async ({ updated }) => {
      await qc.invalidateQueries({ queryKey: catalogKey(ws) });
      toast(t('marking.bulkResult', { count: fmtNumber(updated) }));
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !update.isPending) onClose(); }}>
      <DialogContent title={t('marking.bulkTitle')} description={t('marking.selectedProducts', { count: fmtNumber(ids.length) })} footer={
        <>
          <Button disabled={update.isPending} onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={update.isPending} disabled={ids.length > 500} onClick={() => update.mutate()}>{t('common.save')}</Button>
        </>
      }>
        <Field label={t('marking.groupLabel')}>
          {({ id }) => <Select id={id} value={group} disabled={update.isPending} onValueChange={v => setGroup(v as typeof group)} options={[
            ...groups.map(value => ({ value, label: t(`marking.groups.${value}`) })),
            { value: 'off', label: t('marking.disable') },
          ]} />}
        </Field>
        {ids.length > 500 && <Alert tone="warn">{t('marking.bulkLimit')}</Alert>}
        {update.error && <Alert tone="danger">{errorMessage(update.error)}</Alert>}
      </DialogContent>
    </Dialog>
  );
}
