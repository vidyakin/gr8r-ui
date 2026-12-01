/* Каталог на клиенте: единицы, дерево категорий, характеристики, товары и услуги.
   Всё живёт в кэше TanStack Query под ключом ['ws', id, 'catalog', …]; realtime помечает его устаревшим по событиям
   unit / product_category / attribute_def / product (см. data/realtime.ts). */
import * as React from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldOptions, FieldType, MarkingGroup, MarkingKind, ProductKind, VatRate } from '@erp/shared';
import { toast } from '@/components/ui';
import { errorMessage } from '../data/api';
import { call, useWsId, type MetaField } from '../meta/data';
import { useModuleReady } from '../licensing/data';

import { useSession } from '../data/session';
import { uuidv7 } from '../lib/uuid';
import { fmtAmount } from '@/i18n';

export interface Unit {
  id: string;
  code: string;
  name: string;
  symbol: string;
  isBase: boolean;
}

export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  /** id предков и самой категории через «/» */
  path: string;
  sortOrder: number;
  /** Товары прямо в категории */
  productCount: number;
}

export interface Attribute {
  id: string;
  categoryId: string;
  key: string;
  name: string;
  type: FieldType;
  required: boolean;
  unit: string;
  options: FieldOptions;
  sortOrder: number;
  /** Унаследована от предка */
  inherited: boolean;
  categoryName: string;
}

export interface Product {
  id: string;
  kind: ProductKind;
  sku: string;
  name: string;
  description: string;
  barcode: string;
  unitCode: string;
  vatRate: VatRate;
  price: string;
  purchasePrice: string;
  /** Срок поставки, дней (в расчёте потребностей) */
  leadDays: number;
  categoryId: string | null;
  /** Поставщик по умолчанию: заказы поставщикам по потребности создаются на него */
  defaultSupplierId: string | null;
  attrs: Record<string, unknown>;
  /** Товар-родитель: вариант товара (комбинация параметров с флажком «разрез склада») */
  parentProductId: string | null;
  /** Значения параметров, дающих вариант: { color: 'white' } */
  variantValues: Record<string, string>;
  isActive: boolean;
  /** Комплект (набор как в УНФ) */
  isKit: boolean;
  /** Учёт по серийным номерам и гарантия, мес. */
  trackSerials: boolean;
  /** Партионный учёт (задача 1187) */
  trackBatches: boolean;
  markingEnabled: boolean;
  markingGroup: MarkingGroup | null;
  gtin: string | null;
  markingKind: MarkingKind;
  /** Срок годности, дней */
  shelfLifeDays: number | null;
  warrantyMonths: number | null;
  /** Повторить продажу через, дн. (пусто — нет) */
  repeatSaleDays: number | null;
  /** Длительность приёма, мин (задача 1171) */
  appointmentMinutes: number | null;
  /** Вес, кг (задача 1100) */
  weightKg: string | null;
  /** Насыпная плотность, т/м³ (модуль «Добыча») */
  bulkDensity: string | null;
  /** Вид номенклатуры (задача 1172) */
  productKindId: string | null;
  /** Основная картинка: вложение товара (задача 1192); пусто — нет */
  imageAttachmentId: string | null;
  custom: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ProductParams {
  categoryId?: string;
  q?: string;
  kind?: ProductKind;
  active?: boolean;
}

export const catalogKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'catalog', ...rest] as const;

/** Деньги: «1,234.50» / «1 234,50» по языку — строка из API → число для показа. Расчёты идут на сервере и в @erp/shared (BigInt), здесь только вывод */
export const money = fmtAmount;

/** Контрагенты: поставщик по умолчанию для товара */
export function useCompanies() {
  const ws = useWsId();
  return useQuery({ queryKey: catalogKey(ws, 'companies'), queryFn: async () => (await call<{ items: { id: string; name: string }[] }>(ws, 'GET', '/companies?limit=200')).items, staleTime: Infinity });
}

/** Контрагенты с флажком «Поставщик»; выбранный раньше (selected) остаётся в списке, даже если флажок снят */
export function useSuppliers(selected?: string | null) {
  const ws = useWsId();
  const all = useCompanies();
  const q = useQuery({ queryKey: catalogKey(ws, 'suppliers'), queryFn: async () => (await call<{ items: { id: string; name: string }[] }>(ws, 'GET', '/companies?role=supplier&limit=200')).items, staleTime: 30_000 });
  const items = React.useMemo(() => {
    const list = q.data ?? [];
    const extra = selected && !list.some(c => c.id === selected) ? all.data?.find(c => c.id === selected) : undefined;
    return extra ? [...list, extra] : list;
  }, [q.data, all.data, selected]);
  return { ...q, data: items };
}

export function useUnits() {
  const ws = useWsId();
  return useQuery({ queryKey: catalogKey(ws, 'units'), queryFn: async () => (await call<{ items: Unit[] }>(ws, 'GET', '/units?limit=200')).items, staleTime: Infinity });
}

/** Упаковка товара: единица с коэффициентом в базовую («упак = 100 шт») */
export interface ProductUnit {
  unitCode: string;
  /** Базовых единиц в одной такой, строкой numeric(18,6) */
  factor: string;
}

/** Упаковки товара; событие product.updated сбрасывает ключ каталога */
export function useProductUnits(productId: string | null | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: catalogKey(ws, 'product-units', productId),
    enabled: !!productId,
    queryFn: async () => call<{ baseUnitCode: string; items: ProductUnit[] }>(ws, 'GET', `/products/${productId}/units`),
    staleTime: 60_000,
  });
}

export function useSaveProductUnits(productId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (items: ProductUnit[]) => (await call<{ items: ProductUnit[] }>(ws, 'PUT', `/products/${productId}/units`, { items })).items,
    onSuccess: items => qc.setQueryData(catalogKey(ws, 'product-units', productId), (old: { baseUnitCode: string; items: ProductUnit[] } | undefined) => (old ? { ...old, items } : old)),
    onError: e => toast.error(errorMessage(e)),
  });
}

export interface ProductKitItem {
  id: string;
  componentProductId: string;
  componentName: string;
  componentSku: string;
  componentUnitCode: string;
  componentPrice: string;
  componentPurchasePrice: string;
  componentIsKit: boolean;
  qty: string;
  priceShare: string | null;
  sortOrder: number;
}

export function useProductKitItems(productId: string | null | undefined, enabled = true) {
  const ws = useWsId();
  return useQuery({
    queryKey: catalogKey(ws, 'product-kit-items', productId),
    enabled: !!productId && enabled,
    queryFn: async () => call<{ isKit: boolean; items: ProductKitItem[] }>(ws, 'GET', `/products/${productId}/kit-items`),
    staleTime: 60_000,
  });
}

export function useSaveProductKitItems(productId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (items: { componentProductId: string; qty: string; priceShare: string | null }[]) =>
      (await call<{ items: ProductKitItem[] }>(ws, 'PUT', `/products/${productId}/kit-items`, { items })).items,
    onSuccess: items => {
      qc.setQueryData(catalogKey(ws, 'product-kit-items', productId), (old: { isKit: boolean; items: ProductKitItem[] } | undefined) =>
        old ? { ...old, items } : { isKit: true, items },
      );
      void qc.invalidateQueries({ queryKey: catalogKey(ws) });
    },
    onError: e => toast.error(errorMessage(e)),
  });
}

/** Обозначение единицы по коду ОКЕИ */
export const unitSymbol = (units: Unit[] | undefined, code: string) => units?.find(u => u.code === code)?.symbol ?? code;

export function useCategories(enabled = true) {
  const ws = useWsId();
  return useQuery({ queryKey: catalogKey(ws, 'categories'), enabled, queryFn: async () => (await call<{ items: Category[] }>(ws, 'GET', '/product-categories')).items, staleTime: Infinity });
}

export function useAttributes(categoryId: string | null | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: catalogKey(ws, 'attributes', categoryId),
    queryFn: async () => (await call<{ items: Attribute[] }>(ws, 'GET', `/product-categories/${categoryId}/attributes`)).items,
    enabled: !!categoryId,
    staleTime: Infinity,
  });
}

const PAGE = 200;

/** Страница списка каталога: по 100 строк, фильтры и сортировка — на сервере */
export const CATALOG_PAGE = 100;

/** Список каталога постранично (виртуальная прокрутка подгружает следующие страницы); total — всего по фильтрам на сервере */
export function useProductPages(params: ProductParams & { productKindId?: string; sort?: string }) {
  const ws = useWsId();
  const q = useInfiniteQuery({
    queryKey: catalogKey(ws, 'product-pages', params),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const sp = new URLSearchParams({ limit: String(CATALOG_PAGE), offset: String(pageParam), sort: params.sort || 'name' });
      if (params.categoryId) sp.set('categoryId', params.categoryId);
      if (params.q) sp.set('q', params.q);
      if (params.kind) sp.set('kind', params.kind);
      if (params.active !== undefined) sp.set('active', String(params.active));
      if (params.productKindId) sp.set('productKindId', params.productKindId);
      return call<{ items: Product[]; total: number; offset: number }>(ws, 'GET', `/products?${sp}`);
    },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && loaded < last.total ? loaded : undefined;
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
  const rows = React.useMemo(() => (q.data?.pages ?? []).flatMap(p => p.items), [q.data]);
  return { ...q, rows, total: q.data?.pages[0]?.total ?? 0 };
}

/** Всего позиций в каталоге (с товарами без категории — дерево считает только по категориям) */
export function useProductTotal() {
  const ws = useWsId();
  return useQuery({ queryKey: catalogKey(ws, 'product-total'), queryFn: async () => (await call<{ total: number }>(ws, 'GET', '/products?limit=1')).total, staleTime: Infinity });
}

export function useProducts(params: ProductParams = {}, { enabled = true, all = false } = {}) {
  const ws = useWsId();
  return useQuery({
    queryKey: catalogKey(ws, 'products', params, ...(all ? ['all'] : [])),
    enabled,
    queryFn: async () => {
      const rows: Product[] = [];
      for (let offset = 0; all || offset < 2000; ) {
        const sp = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort: 'name' });
        if (params.categoryId) sp.set('categoryId', params.categoryId);
        if (params.q) sp.set('q', params.q);
        if (params.kind) sp.set('kind', params.kind);
        if (params.active !== undefined) sp.set('active', String(params.active));
        const page = await call<{ items: Product[]; total: number }>(ws, 'GET', `/products?${sp}`);
        rows.push(...page.items);
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
      }
      return rows;
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useProduct(id: string | undefined) {
  const ws = useWsId();  return useQuery({ queryKey: catalogKey(ws, 'product', id), queryFn: () => call<Product>(ws, 'GET', `/products/${id}`), enabled: !!id, staleTime: 30_000, retry: false });
}

/** Варианты товара: комбинации значений параметров с флажком «разрез склада» */
export function useVariants(productId: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: catalogKey(ws, 'variants', productId), queryFn: async () => (await call<{ items: Product[] }>(ws, 'GET', `/products/${productId}/variants`)).items, enabled: !!productId, staleTime: 30_000 });
}

/** Генератор «создать все комбинации»: по select-параметрам с флажком «разрез склада» */
export function useGenerateVariants() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (productId: string) => call<{ created: number; total: number }>(ws, 'POST', `/products/${productId}/variants/generate`),
    onSettled: () => qc.invalidateQueries({ queryKey: catalogKey(ws) }),
  });
}

/** Поиск товаров для выбора в формах (материал в спецификации, товар изделия) */
export const searchProducts = async (ws: string, q: string, kind?: ProductKind, limit = 12, counterpartyId?: string | null) => {
  const sp = new URLSearchParams({ limit: String(limit), sort: 'name', active: 'true' });
  // контрагент документа: поиск находит и по артикулу контрагента
  if (counterpartyId) sp.set('counterpartyId', counterpartyId);
  if (q) sp.set('q', q);
  if (kind) sp.set('kind', kind);
  return (await call<{ items: Product[] }>(ws, 'GET', `/products?${sp}`)).items;
};

/** Роль admin и выше: единицы, категории, характеристики и участки меняют они */
export function useIsAdmin() {
  const { active } = useSession();
  return active?.role === 'owner' || active?.role === 'admin';
}

/** Вызов API с обновлением кэша каталога и тостом об ошибке; возвращает null при ошибке */
export function useCatalogApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return React.useCallback(
    async <T,>(method: string, path: string, json?: unknown): Promise<T | null> => {
      try {
        const r = await call<T>(ws, method, path, json);
        await qc.invalidateQueries({ queryKey: catalogKey(ws) });
        return r;
      } catch (e) {
        toast.error(errorMessage(e));
        return null;
      }
    },
    [ws, qc],
  );
}

/** Мутации товаров с оптимистичным обновлением списков */
export function useProductMutations() {
  const ws = useWsId();
  const qc = useQueryClient();
  const prefix = catalogKey(ws, 'products');
  const settle = () => qc.invalidateQueries({ queryKey: catalogKey(ws) });
  const patchLists = (fn: (list: Product[]) => Product[]) => qc.setQueriesData<Product[]>({ queryKey: prefix }, old => (old ? fn(old) : old));

  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => call<Product>(ws, 'POST', '/products', { id: uuidv7(), ...body }),
    onSuccess: row => patchLists(list => (list.some(r => r.id === row.id) ? list : [...list, row])),
    onSettled: settle,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) => call<Product>(ws, 'PATCH', `/products/${v.id}`, v.patch),
    onMutate: v => {
      const snap = qc.getQueriesData<Product[]>({ queryKey: prefix });
      const single = qc.getQueryData<Product>(catalogKey(ws, 'product', v.id));
      const apply = (p: Product): Product => {
        const next: Product = { ...p, ...(v.patch as Partial<Product>) };
        if (v.patch.attrs) {
          const attrs = { ...p.attrs };
          for (const [k, x] of Object.entries(v.patch.attrs as Record<string, unknown>)) if (x === null || x === '') delete attrs[k];
          else attrs[k] = x;
          next.attrs = attrs;
        }
        if (v.patch.custom) {
          const custom = { ...p.custom };
          for (const [k, x] of Object.entries(v.patch.custom as Record<string, unknown>)) if (x === null || x === '') delete custom[k];
          else custom[k] = x;
          next.custom = custom;
        }
        return next;
      };
      patchLists(list => list.map(p => (p.id === v.id ? apply(p) : p)));
      if (single) qc.setQueryData(catalogKey(ws, 'product', v.id), apply(single));
      return { snap, single };
    },
    onError: (e, v, ctx) => {
      for (const [key, data] of ctx?.snap ?? []) qc.setQueryData(key, data);
      if (ctx?.single) qc.setQueryData(catalogKey(ws, 'product', v.id), ctx.single);
      toast.error(errorMessage(e));
    },
    onSettled: settle,
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/products/${id}`),
    onMutate: id => patchLists(list => list.filter(r => r.id !== id)),
    onError: e => toast.error(errorMessage(e)),
    onSettled: settle,
  });
  const restore = useMutation({ mutationFn: (id: string) => call(ws, 'POST', `/products/${id}/restore`), onSettled: settle });
  return { create, update, remove, restore };
}

/* ---------------- нормы времени работ ---------------- */

/** Норма времени работы: норма на единицу и участок по умолчанию (таблица operations) */
export interface WorkNorm {
  productId: string;
  name: string;
  sku: string;
  unitCode: string;
  archived: boolean;
  /** Норма времени на единицу работы, ч */
  normHours: string;
  /** Участок по умолчанию */
  workCenterId: string | null;
}

export function useWorkNorms() {
  const ws = useWsId();
  const on = useModuleReady('services');
  return useQuery({ queryKey: catalogKey(ws, 'work-norms'), queryFn: () => call<{ items: WorkNorm[] }>(ws, 'GET', '/services/work-norms'), staleTime: Infinity, enabled: on });
}

/** Норма времени работы и участок по умолчанию */
export function useSaveWorkNorm() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { productId: string; normHours: string; workCenterId?: string | null }) => call(ws, 'PUT', `/services/work-norms/${v.productId}`, { normHours: v.normHours, workCenterId: v.workCenterId ?? null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: catalogKey(ws, 'work-norms') }),
    onError: e => toast.error(errorMessage(e)),
  });
}

/** Участки: список для выбора участка по умолчанию у работы */
export function useWorkCenters() {
  const ws = useWsId();
  const on = useModuleReady('production');
  return useQuery({ enabled: on, queryKey: catalogKey(ws, 'work-centers'), queryFn: () => call<{ items: { id: string; name: string }[] }>(ws, 'GET', '/work-centers?limit=200'), staleTime: Infinity });
}

/* ---------------- дерево категорий ---------------- */

export interface CategoryNode extends Category {
  children: CategoryNode[];
  depth: number;
  /** Товары в категории и во всех подкатегориях */
  total: number;
}

export function buildCategoryTree(list: Category[]): CategoryNode[] {
  const byParent = new Map<string | null, Category[]>();
  for (const c of list) byParent.set(c.parentId, [...(byParent.get(c.parentId) ?? []), c]);
  const make = (c: Category, depth: number): CategoryNode => {
    const children = (byParent.get(c.id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map(k => make(k, depth + 1));
    return { ...c, children, depth, total: c.productCount + children.reduce((s, k) => s + k.total, 0) };
  };
  return (byParent.get(null) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map(c => make(c, 0));
}

/** Дерево плоским списком в порядке обхода (для select и таблицы) */
export const flattenTree = (nodes: CategoryNode[]): CategoryNode[] => nodes.flatMap(n => [n, ...flattenTree(n.children)]);

/** Название категории с цепочкой предков: «Мебель / Столы» */
export function categoryPath(list: Category[] | undefined, id: string | null | undefined): string {
  if (!list || !id) return '';
  const by = new Map(list.map(c => [c.id, c]));
  const c = by.get(id);
  return c ? c.path.split('/').map(x => by.get(x)?.name ?? '').filter(Boolean).join(' / ') : '';
}

/** Характеристика категории как поле конструктора: те же FieldInput / FieldValue / validateRecord */
export const attributeAsField = (a: Attribute): MetaField => ({
  id: a.id,
  entityId: a.categoryId,
  key: a.key,
  name: a.unit ? `${a.name}, ${a.unit}` : a.name,
  type: a.type,
  required: a.required,
  unique: false,
  filterable: false,
  options: a.options,
  sortOrder: a.sortOrder,
  isSystem: false,
  archivedAt: null,
});
