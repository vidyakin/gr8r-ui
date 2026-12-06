/* Выпадающий список поставщиков в строке сметы: при открытии подгружает цены поставщиков по товару
   и показывает цену рядом с названием (или 0,00, если у поставщика нет цены). */
import * as React from 'react';
import { Select } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { useProductSupplierPrices } from '../docs/data';

const NO_SUPPLIER = '__none';

export interface EstimateSupplierOption {
  id: string;
  name: string;
}

export function EstimateSupplierSelect({
  productId,
  supplierId,
  suppliers,
  onChange,
}: {
  productId: string | null;
  supplierId: string | null;
  suppliers: EstimateSupplierOption[];
  onChange: (supplierId: string | null) => void;
}) {
  const tt = useT();
  const [open, setOpen] = React.useState(false);
  const prices = useProductSupplierPrices(productId ?? undefined, open && !!productId);

  const priceByCompany = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const item of prices.data ?? []) {
      if (item.price != null) map.set(item.companyId, item.price);
    }
    return map;
  }, [prices.data]);

  const options = React.useMemo(
    () => [
      { value: NO_SUPPLIER, label: tt('estimates.supplierNone') },
      ...suppliers.map(c => ({
        value: c.id,
        label: open ? `${c.name} — ${fmtAmount(priceByCompany.get(c.id) ?? '0')}` : c.name,
      })),
    ],
    [suppliers, open, priceByCompany, tt],
  );

  return (
    <Select
      size="sm"
      open={open}
      onOpenChange={setOpen}
      aria-label={tt('estimates.columns.supplier')}
      value={supplierId ?? NO_SUPPLIER}
      onValueChange={v => onChange(v === NO_SUPPLIER ? null : v)}
      options={options}
    />
  );
}
