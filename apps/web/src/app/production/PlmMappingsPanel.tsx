/* Ручные сопоставления пакета PLM: строка на каждую позицию пакета — привязка к товару каталога,
   к спецификации или создание новой записи по данным PLM. Черновик выбора живёт здесь (useMappingDraft),
   чтобы шапка пакета знала, есть ли несохранённые правки, и не давала применить устаревшее сравнение. */
import * as React from 'react';
import { Link2 } from 'lucide-react';
import { Badge, Button, EmptyState, Input, Select, Skeleton, toast, type SelectOption } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { useProducts } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useSnapshot } from './data';
import { PlmMatchRuleBadge } from './plm-badges';
import {
  mappingChoice, mappingPatch, plmFactorProblem, plmRefKey, plmRefLabel,
  useUpdatePlmMappings, type PlmBatch, type PlmMappingChoice, type PlmMappingPatch, type PlmPosition,
} from './plm-data';

/** Сколько записей показываем в списке выбора; остальное находится поиском (у каталога бывают тысячи позиций) */
const OPTION_LIMIT = 200;

export interface MappingDraft {
  positions: PlmPosition[];
  /** Позиции, которым нужен выбор человека: нет совпадения или будет создана новая запись */
  attention: Set<string>;
  choiceOf: (pos: PlmPosition) => PlmMappingChoice;
  setChoice: (pos: PlmPosition, choice: PlmMappingChoice) => void;
  factorOf: (pos: PlmPosition) => string;
  setFactor: (pos: PlmPosition, value: string) => void;
  factorInvalid: (pos: PlmPosition) => boolean;
  /** Единицы PLM отличаются от единиц записи ERP — без коэффициента пакет не применить */
  needsFactor: (pos: PlmPosition) => boolean;
  unitOf: (pos: PlmPosition) => { plm: string; erp: string };
  optionsFor: (pos: PlmPosition) => SelectOption[];
  search: string;
  setSearch: (value: string) => void;
  /** Патч для PATCH /plm/batches/:id/mappings: строка на каждую позицию, «auto» снимает ручную привязку */
  patch: PlmMappingPatch[];
  /** То же без строк «auto» — так сравниваем черновик с сохранёнными сопоставлениями */
  effective: PlmMappingPatch[];
  dirty: boolean;
  valid: boolean;
  /** Справочники (товары каталога и спецификации) ещё грузятся — списки выбора пока пустые */
  loading: boolean;
}

/**
 * Черновик сопоставлений. Значение строки выводится из сохранённого сопоставления, пока пользователь
 * его не изменил: после «Сохранить» сервер перечитывается, и не тронутые строки остаются как есть.
 */
export function useMappingDraft(batch: PlmBatch): MappingDraft {
  const t = useT();
  const products = useProducts({ kind: 'goods' });
  const snapshot = useSnapshot();
  const positions = batch.diff?.positions ?? [];

  const specIds = React.useMemo(() => new Set((snapshot.data?.items ?? []).map(item => item.id)), [snapshot.data]);
  const isSpec = React.useCallback((id: string) => specIds.has(id), [specIds]);
  const mappingByKey = React.useMemo(() => new Map(batch.mappings.map(row => [plmRefKey(row), row])), [batch.mappings]);
  const payloadItems = React.useMemo(() => new Map(batch.payload.items.map(item => [plmRefKey(item), item])), [batch.payload]);
  const [choices, setChoices] = React.useState<Record<string, PlmMappingChoice>>({});
  const [factors, setFactors] = React.useState<Record<string, string>>({});
  const [search, setSearch] = React.useState('');

  const savedChoice = React.useCallback((pos: PlmPosition) => {
    const key = plmRefKey(pos.item);
    return choices[key] ?? mappingChoice(mappingByKey.get(key), isSpec);
  }, [choices, mappingByKey, isSpec]);

  const savedFactor = (pos: PlmPosition) => {
    const key = plmRefKey(pos.item);
    if (factors[key] !== undefined) return factors[key]!;
    const saved = mappingByKey.get(key);
    return saved && 'unitFactor' in saved && saved.unitFactor ? saved.unitFactor : '';
  };

  const unitOf = (pos: PlmPosition) => ({
    plm: payloadItems.get(plmRefKey(pos.item))?.unitCode ?? '',
    erp: pos.specification?.after.unitCode ?? pos.product.after.unitCode,
  });
  const needsFactor = (pos: PlmPosition) => {
    const { plm, erp } = unitOf(pos);
    return !!plm && !!erp && plm !== erp;
  };

  const factorInvalid = (pos: PlmPosition) => {
    const value = savedFactor(pos);
    // Пустое поле — ошибка только там, где без пересчёта единиц пакет не применить
    return value.trim() ? plmFactorProblem(value) : needsFactor(pos);
  };

  // Списки для выбора: товары каталога и спецификации. Поиск сужает их, чтобы не отдавать тысячи пунктов в DOM
  const lists = React.useMemo(() => ({
    products: (products.data ?? []).filter(p => p.isActive).map(product => ({
      value: `p:${product.id}`,
      label: `${t('plm.detail.optProduct')} · ${product.name}${product.sku ? ` · ${product.sku}` : ''}`,
    })),
    specs: (snapshot.data?.items ?? []).filter(item => !item.isInvalid).map(item => ({
      value: `s:${item.id}`,
      label: `${t('plm.detail.optSpec')} · ${item.name}${item.code ? ` · ${item.code}` : ''}${item.revision ? ` · ${item.revision}` : ''}`,
    })),
  }), [products.data, snapshot.data, t]);

  const visible = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const cut = (list: SelectOption[]) => (q ? list.filter(option => String(option.label).toLowerCase().includes(q)) : list).slice(0, OPTION_LIMIT);
    return { products: cut(lists.products), specs: cut(lists.specs) };
  }, [lists, search]);

  const optionsFor = (pos: PlmPosition): SelectOption[] => {
    const selected = savedChoice(pos);
    // Материалу подходит только товар каталога, изделию — ещё и спецификация
    const order = pos.specification ? [visible.specs, visible.products] : [visible.products, visible.specs];
    const all = [lists.specs, lists.products].flat();
    const options: SelectOption[] = [
      { value: 'auto', label: t('plm.detail.matchAuto') },
      { value: 'create', label: t('plm.detail.matchCreate') },
      ...order.flat(),
    ];
    // Выбранная запись может не попасть в отфильтрованный список — возвращаем её, иначе триггер покажет пустоту
    if (selected !== 'auto' && selected !== 'create' && !options.some(option => option.value === selected)) {
      const found = all.find(option => option.value === selected);
      if (found) options.push(found);
    }
    return options;
  };

  const patch = positions.map(pos => mappingPatch(pos.item, savedChoice(pos), savedFactor(pos)));
  const effective = patch.filter(row => row.action !== 'auto');
  const signature = (rows: PlmMappingPatch[]) => JSON.stringify(rows
    .map(row => [plmRefKey(row), row.action, 'entityId' in row ? row.entityId : '', 'unitFactor' in row && row.unitFactor ? row.unitFactor : ''])
    .sort());

  // «Требует выбора» — позиция, для которой при применении будет создана новая запись.
  // Ручную привязку сервер помечает правилом `none`, но запись уже выбрана: на это смотрим отдельно.
  const attention = new Set(positions
    .filter(pos => !pos.product.before || (pos.specification !== null && !pos.specification.before))
    .map(pos => plmRefKey(pos.item)));

  return {
    positions,
    attention,
    choiceOf: savedChoice,
    setChoice: (pos, choice) => setChoices(current => ({ ...current, [plmRefKey(pos.item)]: choice })),
    factorOf: savedFactor,
    setFactor: (pos, value) => setFactors(current => ({ ...current, [plmRefKey(pos.item)]: value })),
    factorInvalid,
    needsFactor,
    unitOf,
    optionsFor,
    search,
    setSearch,
    patch,
    effective,
    dirty: signature(effective) !== signature(batch.mappings),
    valid: positions.every(pos => !factorInvalid(pos)),
    loading: products.isPending || snapshot.isPending,
  };
}

export function PlmMappingsPanel({ batch, draft, disabled }: { batch: PlmBatch; draft: MappingDraft; disabled: boolean }) {
  const t = useT();
  const save = useUpdatePlmMappings(batch.id);

  if (!draft.positions.length) {
    return <EmptyState icon={<Link2 size={20} />} title={t('plm.detail.noPositions')} />;
  }
  if (draft.loading) return <Skeleton w="100%" h={140} />;

  const submit = () => {
    save.mutate(draft.patch, {
      onSuccess: () => toast(t('plm.detail.mappingsSaved')),
      onError: e => toast.error(errorMessage(e)),
    });
  };

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Input
          size="sm"
          aria-label={t('plm.detail.searchRecords')}
          placeholder={t('plm.detail.searchRecords')}
          value={draft.search}
          maxLength={120}
          onChange={e => draft.setSearch(e.target.value)}
        />
        <span className="muted">{t('plm.detail.mappingsHint')}</span>
        <span className="sp" />
        {/* У применённого или отклонённого пакета сопоставления только для чтения: сохранять нечего */}
        {!disabled && draft.dirty && <Badge tone="amber">{t('plm.detail.mappingsDirty')}</Badge>}
        {!disabled && (
          <Button size="sm" onClick={submit} disabled={save.isPending || !draft.valid}>
            {save.isPending ? t('plm.detail.savingMappings') : t('plm.detail.saveMappings')}
          </Button>
        )}
      </div>
      {/* Таблица с полями ввода шире телефона: прокручиваем её саму, а не всю страницу */}
      <div style={{ overflowX: 'auto' }}>
        <table className="tbl" style={{ minWidth: 880 }}>
          <thead>
            <tr>
              <th style={{ width: 220 }}>{t('plm.detail.colExternal')}</th>
              <th>{t('plm.detail.colName')}</th>
              <th style={{ width: 140 }}>{t('plm.detail.colMatch')}</th>
              <th style={{ width: 260 }}>{t('plm.detail.colEntity')}</th>
              <th style={{ width: 120 }}>{t('plm.detail.unit')}</th>
              <th style={{ width: 120 }}>{t('plm.detail.unitFactor')}</th>
            </tr>
          </thead>
          <tbody>
            {draft.positions.map(pos => {
              const key = plmRefKey(pos.item);
              const units = draft.unitOf(pos);
              const needsFactor = draft.needsFactor(pos);
              const invalid = draft.factorInvalid(pos);
              return (
                <tr key={key} data-id={key}>
                  <td>
                    <div className="col" style={{ gap: 2 }}>
                      <span className="mono trunc">{plmRefLabel(pos.item)}</span>
                      {!disabled && draft.attention.has(key) && <span className="faint">{t('plm.detail.needAttention')}</span>}
                    </div>
                  </td>
                  <td className="trunc">{pos.name}</td>
                  <td>
                    {pos.matchedBy === 'manual'
                      ? <Badge tone="violet">{t('plm.detail.matchedBy.manual')}</Badge>
                      : <PlmMatchRuleBadge rule={pos.matchedRule} />}
                  </td>
                  <td>
                    <Select
                      size="sm"
                      aria-label={t('plm.detail.colEntity')}
                      value={draft.choiceOf(pos)}
                      disabled={disabled}
                      onValueChange={value => draft.setChoice(pos, value as PlmMappingChoice)}
                      options={draft.optionsFor(pos)}
                    />
                  </td>
                  <td className="muted num">
                    {units.plm && units.erp && units.plm !== units.erp ? `${units.plm} → ${units.erp}` : units.erp || units.plm || '—'}
                  </td>
                  <td>
                    {needsFactor || draft.factorOf(pos) ? (
                      <Input
                        size="sm"
                        aria-label={`${t('plm.detail.unitFactor')} ${plmRefLabel(pos.item)}`}
                        placeholder={needsFactor ? t('plm.detail.factorRequired') : '1'}
                        value={draft.factorOf(pos)}
                        invalid={invalid}
                        inputMode="decimal"
                        disabled={disabled}
                        maxLength={19}
                        onChange={e => draft.setFactor(pos, e.target.value)}
                      />
                    ) : <span className="faint">1</span>}
                  </td>
                </tr>
              );
            })}
            </tbody>
        </table>
      </div>
      <div className="muted">
        {t('plm.detail.positionsCount', { count: fmtNumber(draft.positions.length) })}
        {' · '}
        {t('plm.detail.needAttentionCount', { count: fmtNumber(draft.attention.size) })}
      </div>
    </div>
  );
}
