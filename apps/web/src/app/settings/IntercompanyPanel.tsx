/* Настройки Intercompany (вкладка в Настройки → Организации): тумблер, правила передачи, дефициты и взаиморасчёты. */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import { Badge, Button, Field, IconButton, Input, Select, Switch, toast } from '@/components/ui';
import { fmtAmount } from '@/i18n';
import { call, useWsId } from '../meta/data';
import { useDocsApi, useInventorySettings, type Organization } from '../docs/data';
import { SRow } from './parts';

interface IcRule {
  id: string;
  sellerOrganizationId: string;
  sellerOrganizationName: string;
  buyerOrganizationId: string;
  buyerOrganizationName: string;
  priceMode: 'cost' | 'cost_markup' | 'manual';
  markupPct: string;
  active: boolean;
}

interface IcDeficit {
  buyerOrganizationId: string;
  buyerOrganizationName: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string;
  deficitQty: string;
  suggestedSellerOrganizationId: string | null;
  suggestedSellerOrganizationName: string | null;
  sellerAvailableQty: string;
  suggestedPrice: string;
}

interface IcBalance {
  sellerOrganizationId: string;
  sellerOrganizationName: string;
  buyerOrganizationId: string;
  buyerOrganizationName: string;
  transferred: string;
  paid: string;
  debt: string;
}

const PRICE_MODE_LABELS: Record<IcRule['priceMode'], string> = {
  cost: 'По себестоимости',
  cost_markup: 'Себестоимость + %',
  manual: 'Вручную',
};

export function IntercompanyPanel({ orgs, isAdmin }: { orgs: Organization[]; isAdmin: boolean }) {
  const ws = useWsId();
  const qc = useQueryClient();
  const docsApi = useDocsApi();
  const settings = useInventorySettings();
  const enabled = settings.data?.useIntercompany ?? false;
  const headOrgCount = React.useMemo(() => new Set(orgs.map(o => o.parentOrganizationId ?? o.id)).size, [orgs]);

  const rulesQ = useQuery({ queryKey: ['ws', ws, 'ic', 'rules'], enabled: enabled && !!ws, queryFn: () => call<{ items: IcRule[] }>(ws, 'GET', '/intercompany/rules') });
  const deficitsQ = useQuery({ queryKey: ['ws', ws, 'ic', 'deficits'], enabled: enabled && !!ws, queryFn: () => call<{ items: IcDeficit[] }>(ws, 'GET', '/intercompany/deficits') });
  const balancesQ = useQuery({ queryKey: ['ws', ws, 'ic', 'balances'], enabled: enabled && !!ws, queryFn: () => call<{ items: IcBalance[] }>(ws, 'GET', '/intercompany/balances') });

  const [sellerId, setSellerId] = React.useState('');
  const [buyerId, setBuyerId] = React.useState('');
  const [priceMode, setPriceMode] = React.useState<IcRule['priceMode']>('cost_markup');
  const [markupPct, setMarkupPct] = React.useState('5');
  const [busy, setBusy] = React.useState(false);

  if (headOrgCount < 2 && !enabled) return null;

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['ws', ws, 'ic'] });

  const toggleIc = async (next: boolean) => {
    const r = await docsApi('PATCH', '/stock/settings', { useIntercompany: next });
    if (!r) return;
    void settings.refetch();
    toast(next ? 'Учёт Intercompany включён' : 'Учёт Intercompany отключён');
  };

  const addRule = async () => {
    if (!sellerId || !buyerId || sellerId === buyerId) return toast.error('Выберите две разные организации');
    setBusy(true);
    try {
      await call(ws, 'POST', '/intercompany/rules', { sellerOrganizationId: sellerId, buyerOrganizationId: buyerId, priceMode, markupPct: Number(markupPct) || 0, active: true });
      invalidate();
      toast('Правило Intercompany сохранено');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Ошибка сохранения');
    } finally {
      setBusy(false);
    }
  };

  const removeRule = async (id: string) => {
    await call(ws, 'DELETE', `/intercompany/rules/${id}`);
    invalidate();
    toast('Правило удалено');
  };

  const generateTransfers = async () => {
    setBusy(true);
    try {
      const res = await call<{ createdIds: string[]; skipped: number }>(ws, 'POST', '/intercompany/generate-transfers', {});
      invalidate();
      toast(res.createdIds.length ? `Создано черновиков передачи: ${res.createdIds.length}` : 'Нет дефицитов с доступным продавцом');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Ошибка формирования');
    } finally {
      setBusy(false);
    }
  };

  const orgOptions = orgs.map(o => ({ value: o.id, label: o.name }));
  const rules = rulesQ.data?.items ?? [];
  const deficits = deficitsQ.data?.items ?? [];
  const balances = balancesQ.data?.items ?? [];

  return (
    <div className="sblock" style={{ marginTop: 16 }}>
      <h2 style={{ marginTop: 0 }}>Intercompany (группа компаний)</h2>
      <SRow
        t="Учёт Intercompany (передачи между организациями)"
        d="Ведёт регистр владения товарами по организациям, позволяет оформлять передачи (УПД/ТОРГ-12) между своими юрлицами и исключать внутригрупповые обороты (ВГО) в отчётах."
      >
        <Switch checked={enabled} disabled={!isAdmin} aria-label="Учёт Intercompany" onChange={e => void toggleIc(e.target.checked)} />
      </SRow>

      {enabled && (
        <div className="stack" style={{ gap: 16, marginTop: 14 }}>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Правила передачи</div>
            {rules.length > 0 && (
              <div className="srows-tight" style={{ marginBottom: 10 }}>
                {rules.map(r => (
                  <div key={r.id} className="srow">
                    <div>
                      <div className="t">{r.sellerOrganizationName} → {r.buyerOrganizationName}</div>
                      <div className="d">
                        {PRICE_MODE_LABELS[r.priceMode]}
                        {r.priceMode === 'cost_markup' ? ` (+${r.markupPct}%)` : ''}
                      </div>
                    </div>
                    {isAdmin && (
                      <IconButton size="xs" label="Удалить правило" onClick={() => void removeRule(r.id)}>
                        <Trash2 size={14} />
                      </IconButton>
                    )}
                  </div>
                ))}
              </div>
            )}
            {isAdmin && (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <Field label="Продавец" className="grow">
                  {p => <Select id={p.id} value={sellerId} onValueChange={setSellerId} placeholder="Выберите…" options={orgOptions} />}
                </Field>
                <Field label="Покупатель" className="grow">
                  {p => <Select id={p.id} value={buyerId} onValueChange={setBuyerId} placeholder="Выберите…" options={orgOptions} />}
                </Field>
                <Field label="Цена">
                  {p => (
                    <Select
                      id={p.id}
                      value={priceMode}
                      onValueChange={v => setPriceMode(v as IcRule['priceMode'])}
                      options={[
                        { value: 'cost', label: 'Себестоимость' },
                        { value: 'cost_markup', label: 'Себест. + %' },
                        { value: 'manual', label: 'Вручную' },
                      ]}
                    />
                  )}
                </Field>
                {priceMode === 'cost_markup' && (
                  <Field label="Наценка %">
                    {p => <Input {...p} style={{ width: 84 }} value={markupPct} onChange={e => setMarkupPct(e.target.value)} />}
                  </Field>
                )}
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void addRule()}>
                  <Plus size={13} />
                  Добавить
                </Button>
              </div>
            )}
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <div className="label">Дефициты по организациям ({deficits.length})</div>
              {deficits.length > 0 && (
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void generateTransfers()}>
                  <Wand2 size={13} />
                  Сформировать передачи
                </Button>
              )}
            </div>
            {!deficits.length ? (
              <div className="faint" style={{ fontSize: 12 }}>Отрицательных остатков по организациям нет.</div>
            ) : (
              <div className="srows-tight">
                {deficits.slice(0, 20).map((d, idx) => (
                  <div key={`${d.buyerOrganizationId}-${d.warehouseId}-${d.productId}-${idx}`} className="srow">
                    <div>
                      <div className="t">{d.productName} <Badge tone="neutral">{d.warehouseName}</Badge></div>
                      <div className="d">
                        Дефицит у <b>{d.buyerOrganizationName}</b>: {d.deficitQty} ·{' '}
                        {d.suggestedSellerOrganizationName ? `Продавец: ${d.suggestedSellerOrganizationName} (цена ${fmtAmount(d.suggestedPrice)})` : 'Нет остатка у других юрлиц'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {balances.length > 0 && (
            <div>
              <div className="label" style={{ marginBottom: 6 }}>Взаиморасчёты между организациями</div>
              <div className="srows-tight">
                {balances.map(b => (
                  <div key={`${b.sellerOrganizationId}-${b.buyerOrganizationId}`} className="srow">
                    <div>
                      <div className="t">{b.buyerOrganizationName} должен {b.sellerOrganizationName}</div>
                      <div className="d">Передано: {fmtAmount(b.transferred)} · Оплачено: {fmtAmount(b.paid)}</div>
                    </div>
                    <Badge tone={Number(b.debt) > 0 ? 'accent' : 'neutral'}>{fmtAmount(b.debt)}</Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
