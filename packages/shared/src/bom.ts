/* Себестоимость единицы продукции по спецификации (BOM). Чистая функция: одна и та же на сервере (GET …/cost, тесты)
   и в интерфейсе (мгновенный пересчёт при правке строк). Деньги и количества — десятичные строки, считаем без float (decimal.ts).

   Правила:
     - спецификация задана на партию из `batchQty` единиц; себестоимость единицы = стоимость партии / batchQty;
     - количество приводится к базовым единицам: qty × unitFactor;
     - material: цена × количество × (1 + отход%/100); цену материала подаёт вызывающий (источник цены — настройка воркспейса);
     - work: (hours + setupHours) × ставка (ставка строки, иначе ставка участка) + fixedCost;
     - semi: qty × себестоимость единицы полуфабриката (его спецификация считается рекурсивно, со своими накладными);
     - накладные узла = overheadPct% от ПРЯМЫХ затрат его собственных строк (материалы + работы). Полуфабрикат уже включает
       свои накладные, поэтому накладные родителя на него не начисляются (нет двойного счёта);
     - разбивка «материалы / работы / накладные» собирается по всему дереву: затраты полуфабриката входят в разбивку родителя
       по своим статьям;
     - цикл (изделие прямо или косвенно входит само в себя) — BomCycleError с цепочкой id;
     - expense: расход — услуга подрядчика (окраска, вырубка): входит в плановую себестоимость как материал, но со склада не списывается;
     - параметрическая спецификация: количество строки считается формулой `qtyExpr` над параметрами, строка исключается
       из состава по условию `condition`. Без параметров поведение строго прежнее. */
import type { MaterialPriceSource, SemiMode } from './constants';
import { add, dec, div, fmt, mul, pctOf, withPct, type Dec } from './decimal';
import { compileExpr, ExprError } from './expr';
import { distributeOverhead } from './cost-closing';

export interface BomLineInput {
  id: string;
  /** material — закупаемый товар, semi — полуфабрикат, work — операция, expense — расход (услуга подрядчика):
      входит в плановую себестоимость, но со склада не списывается; output — выходной продукт разборки:
      не расходуется, а приходуется на склад; waste — возвратный отход: приходуется на склад отходов,
      в плановой себестоимости вычитается */
  kind: 'material' | 'semi' | 'work' | 'expense' | 'output' | 'waste';
  qty: string;
  /** Сколько базовых единиц приходится на единицу нормы */
  unitFactor?: string | null;
  /** material */
  productId?: string | null;
  /** output: доля стоимости исходного товара, % (необязательна; если задана хоть одна — заданы все, сумма 100) */
  costShare?: string | null;
  /** work: операция (товар каталога вида «операция») */
  scrapPct?: string | null;
  /** Единица строки: единица товара / продукции */
  unitCode?: string | null;
  /** semi */
  childItemId?: string | null;
  /** semi: режим полуфабриката — stock (списывается со склада) или explode (разворачивается до материалов); по умолчанию stock */
  semiMode?: SemiMode | null;
  /** work */
  operation?: string | null;
  workCenterId?: string | null;
  hours?: string | null;
  setupHours?: string | null;
  rate?: string | null;
  fixedCost?: string | null;
  /** Этап, на котором расходуется материал или выполняется операция */
  stageId?: string | null;
  /** Формула количества строки над параметрами (material, semi, expense); пусто — обычное qty */
  qtyExpr?: string | null;
  /** Условие строки (пусто — строка всегда; ложное условие исключает строку из состава) */
  condition?: string | null;
}

export interface BomItemInput {
  id: string;
  name: string;
  unitCode?: string;
  /** Товар каталога, которым лежит изделие на складе (нужно для остатка полуфабриката) */
  productId?: string | null;
  /** Вид спецификации: сборка (по умолчанию) или разборка — у разборки строки только «выход» и работы */
  mode?: 'assembly' | 'disassembly';
  batchQty: string;
  overheadPct: string;
  lines: BomLineInput[];
  /** Ключи параметров спецификации: по ним проверяются формулы строк */
  paramKeys?: string[];
  /** Значения параметров изделия (заказ покупателя или заказ на производство); пусто — формулы строк не применяются */
  params?: Record<string, unknown> | null;
}

export interface BomPricing {
  /** Цена единицы материала по выбранному источнику; нет значения — материал не оценён (стоимость 0, строка помечается) */
  materialPrice: (productId: string) => string | null | undefined;
  /** Цена единицы возвратного отхода (wastePriceSource: purchase | price | avg_cost); null — отход не оценён */
  wastePrice?: (productId: string) => string | null | undefined;
  /** Ставка участка за час */
  workCenterRate: (workCenterId: string) => string | null | undefined;
}

export interface CostBreakdown {
  materials: string;
  works: string;
  overhead: string;
  /** Вычет возвратных отходов по учётной цене (отрицательное значение); без отходов поля нет */
  waste?: string;
  total: string;
}

export interface CostLine {
  id: string;
  kind: BomLineInput['kind'];
  /** Стоимость строки в стоимости партии родителя */
  cost: string;
  /** Материал не оценён: у товара нет цены по выбранному источнику */
  missingPrice?: boolean;
  /** Количество на партию, посчитанное формулой строки (`qtyExpr`); у строк без формулы нет */
  qty?: string;
  /** Рассчитанное дерево полуфабриката */
  child?: CostNode;
}

export interface CostNode {
  itemId: string;
  name: string;
  batchQty: string;
  overheadPct: string;
  lines: CostLine[];
  /** Стоимость партии */
  batch: CostBreakdown;
  /** Себестоимость единицы (партия / batchQty) */
  unit: CostBreakdown;
}

export class BomCycleError extends Error {
  constructor(public path: string[]) {
    super(`Bill of materials contains a cycle: ${path.join(' → ')}`);
  }
}

interface Parts {
  m: Dec;
  w: Dec;
  o: Dec;
  /** Вычет возвратных отходов (учётная стоимость единицы × количество), не влияет на `direct` (база накладных) */
  wa: Dec;
}

/* ---------------- формулы строк спецификации ----------------

   Строка спецификации может считать количество формулой над параметрами (`qtyExpr`) и исключаться из состава
   по условию (`condition`). Без параметров и формул поведение строго прежнее: qty берётся как есть, условий нет.
   Формулы читают вычислитель expr.ts (свой разбор, без eval) — он же проверяет идентификаторы по ключам параметров. */

/** Ошибка вычисления формулы строки: неизвестный или незаполненный параметр, деление на ноль, нечисловой результат, отрицательное количество */
export class BomFormulaError extends Error {
  constructor(
    message: string,
    public lineId: string,
    public code: string,
  ) {
    super(message);
    this.name = 'BomFormulaError';
  }
}

const formulaError = (lineId: string, e: unknown): BomFormulaError => {
  if (e instanceof ExprError) {
    const code = e.code === 'unknown_param' || e.code === 'missing_param' ? 'formula_param' : e.code;
    return new BomFormulaError(`Line ${lineId}: ${e.message}`, lineId, code);
  }
  return new BomFormulaError(`Line ${lineId}: the formula cannot be calculated`, lineId, 'formula_error');
};

/** Количество строки в базовой единице: формула `qtyExpr` над параметрами изделия, иначе обычное `qty`.
    У работы результат формулы — денежная сумма, коэффициент единиц к ней не применяется. */
export function lineQty(l: BomLineInput, params: Record<string, unknown> | null | undefined, keys: string[], lineId = l.id): Dec {
  const expr = l.qtyExpr?.trim();
  const factor = dec(l.kind === 'work' ? '1' : l.unitFactor ?? '1');
  if (!expr) return mul(dec(l.qty), factor);
  if (!params) throw new BomFormulaError(`Line ${lineId}: the specification has parameters — fill their values in the order`, lineId, 'formula_param');
  try {
    const v = compileExpr(expr, keys).run(params as never);
    if (typeof v !== 'number') throw new ExprError('type', `the formula “${expr}” is not a number`);
    if (dec(v) < 0n) throw new ExprError('domain', `the formula “${expr}” gives a negative quantity`);
    return mul(dec(v), factor);
  } catch (e) {
    throw formulaError(lineId, e);
  }
}

/** Фиксированная сумма работы: формула строки (`qtyExpr` у работы считает сумму на партию), иначе обычный `fixedCost` */
export function lineFixedCost(l: BomLineInput, params: Record<string, unknown> | null | undefined, keys: string[], lineId = l.id): Dec {
  return l.qtyExpr?.trim() ? lineQty(l, params, keys, lineId) : dec(l.fixedCost);
}

/** Условие строки: пустое условие — строка всегда; ложное — строка исключается из состава */
export function lineEnabled(l: BomLineInput, params: Record<string, unknown> | null | undefined, keys: string[], lineId = l.id): boolean {
  const cond = l.condition?.trim();
  if (!cond) return true;
  if (!params) throw new BomFormulaError(`Line ${lineId}: the specification has parameters — fill their values in the order`, lineId, 'formula_param');
  try {
    const v = compileExpr(cond, keys).run(params as never);
    if (typeof v !== 'boolean') throw new ExprError('type', `the condition “${cond}” is not true or false`);
    return v;
  } catch (e) {
    throw formulaError(lineId, e);
  }
}

/** Входы разворота, где у изделия `itemId` заданы значения параметров строки (плана, заказа). Без значений — входы как есть:
    изделие без параметров разворачивается по-прежнему, а параметрическое падает на формуле с понятной ошибкой */
export function withItemParams(inputs: BomItemInput[], itemId: string, params: Record<string, unknown> | null | undefined): BomItemInput[] {
  return params && Object.keys(params).length ? inputs.map(i => (i.id === itemId ? { ...i, params } : i)) : inputs;
}

/** Значения параметров для вложенной продукции: по совпадающим ключам (у полуфабриката свой список параметров) */
export function passParams(params: Record<string, unknown> | null | undefined, keys: string[]): Record<string, unknown> | null {
  if (!params) return null;
  const out: Record<string, unknown> = {};
  for (const k of keys) if (params[k] !== undefined && params[k] !== null) out[k] = params[k];
  return out;
}

const out = (p: Parts): CostBreakdown => ({ materials: fmt(p.m), works: fmt(p.w), overhead: fmt(p.o), ...(p.wa !== 0n ? { waste: fmt(p.wa) } : {}), total: fmt(p.m + p.w + p.o + p.wa) });

/** Цепочка id, если по ссылкам на полуфабрикаты можно вернуться в ту же продукцию (от `startId` или в любом месте графа); иначе null */
export function findBomCycle(items: Pick<BomItemInput, 'id' | 'lines'>[], startId?: string): string[] | null {
  const byId = new Map(items.map(i => [i.id, i]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const l of byId.get(id)?.lines ?? []) {
      if (l.kind !== 'semi' || !l.childItemId) continue;
      const c = visit(l.childItemId);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  if (startId) return visit(startId);
  for (const i of items) {
    const c = visit(i.id);
    if (c) return c;
  }
  return null;
}

/** Добавление ребра «item → child» создаст цикл, если item достижим из child (или child — это сам item) */
export function wouldCreateCycle(edges: Map<string, string[]>, itemId: string, childId: string): boolean {
  if (itemId === childId) return true;
  const seen = new Set<string>();
  const stack = [childId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === itemId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(edges.get(id) ?? []));
  }
  return false;
}

/** Дерево себестоимости изделия `rootId`. Полуфабрикат, которого нет в `items`, считается нулевым.
    Параметрическая спецификация: значения `params` у изделия определяют формулы его строк, а вложенной продукции
    передаются по совпадающим ключам — поэтому узел считается отдельно для каждого набора значений */
export function computeBomCost(items: BomItemInput[], rootId: string, pricing: BomPricing): CostNode {
  const byId = new Map(items.map(i => [i.id, i]));
  const memo = new Map<string, CostNode>();
  /** Точные (до 6 знаков) затраты единицы: родитель берёт их, а не округлённые строки результата */
  const exact = new Map<string, Parts>();
  const stack: string[] = [];
  /** Ключ узла: с параметрами — id и набор значений (порядок ключей фиксирован) */
  const nodeKey = (id: string, params: Record<string, unknown> | null | undefined): string => (params ? `${id}::${JSON.stringify(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)))}` : id);

  const node = (id: string, override?: Record<string, unknown> | null): CostNode => {
    const item = byId.get(id);
    const params = override === undefined ? item?.params : override;
    const memoKey = nodeKey(id, params);
    const hit = memo.get(memoKey);
    if (hit) return hit;
    if (stack.includes(id)) throw new BomCycleError([...stack.slice(stack.indexOf(id)), id]);
    if (!item) throw new Error(`Item ${id} not found`);
    const batchQty = dec(item.batchQty);
    if (batchQty <= 0n) throw new RangeError(`Batch quantity of "${item.name}" must be positive`);
    const keys = item.paramKeys ?? [];
    stack.push(id);

    const total: Parts = { m: 0n, w: 0n, o: 0n, wa: 0n };
    let direct = 0n;
    const lines: CostLine[] = [];
    for (const l of item.lines) {
      if (!lineEnabled(l, params, keys)) continue;
      const qty = lineQty(l, params, keys);
      const fq = l.qtyExpr?.trim() ? { qty: fmt(qty) } : {};
      if (l.kind === 'material' || l.kind === 'expense') {
        const price = l.productId ? pricing.materialPrice(l.productId) : null;
        const cost = withPct(mul(qty, dec(price)), dec(l.scrapPct));
        total.m += cost;
        direct += cost;
        lines.push({ id: l.id, kind: l.kind, cost: fmt(cost), ...fq, ...(price === null || price === undefined ? { missingPrice: true } : {}) });
      } else if (l.kind === 'work') {
        const own = l.rate !== null && l.rate !== undefined && l.rate !== '';
        const rate = own ? l.rate : l.workCenterId ? pricing.workCenterRate(l.workCenterId) : null;
        // у работы формула строки считает фиксированную сумму (вместо fixedCost)
        const fixed = l.qtyExpr?.trim() ? qty : dec(l.fixedCost);
        const cost = add(mul(dec(l.hours) + dec(l.setupHours), dec(rate)), fixed);
        total.w += cost;
        direct += cost;
        lines.push({ id: l.id, kind: 'work', cost: fmt(cost) });
      } else if (l.kind === 'output') {
        // выходной продукт разборки: он не затрата, а результат — его стоимость считается при выпуске
        lines.push({ id: l.id, kind: 'output', cost: fmt(0n), ...fq });
      } else if (l.kind === 'waste') {
        // возвратный отход: не затрата, а вычет из себестоимости по учётной цене отхода (wastePriceSource).
        // В «direct» (база накладных) не входит: накладные считаются от прямых затрат без вычета отходов.
        const price = l.productId ? (pricing.wastePrice ?? pricing.materialPrice)(l.productId) : null;
        const cost = mul(qty, dec(price));
        total.wa -= cost;
        lines.push({ id: l.id, kind: 'waste', cost: fmt(-cost), ...fq, ...(price === null || price === undefined ? { missingPrice: true } : {}) });
      } else {
        const childItem = l.childItemId ? byId.get(l.childItemId) : undefined;
        const child = l.childItemId && childItem ? node(l.childItemId, passParams(params, childItem.paramKeys ?? [])) : undefined;
        const cu = child ? exact.get(nodeKey(l.childItemId!, passParams(params, childItem?.paramKeys ?? []))) : undefined;
        if (cu) {
          total.m += mul(qty, cu.m);
          total.w += mul(qty, cu.w);
          total.o += mul(qty, cu.o);
        }
        lines.push({ id: l.id, kind: 'semi', cost: fmt(cu ? mul(qty, cu.m + cu.w + cu.o) : 0n), ...fq, ...(child ? { child } : {}) });
      }
    }
    total.o += pctOf(direct, dec(item.overheadPct));
    stack.pop();

    const unit: Parts = { m: div(total.m, batchQty), w: div(total.w, batchQty), o: div(total.o, batchQty), wa: div(total.wa, batchQty) };
    const res: CostNode = { itemId: id, name: item.name, batchQty: item.batchQty, overheadPct: item.overheadPct, lines, batch: out(total), unit: out(unit) };
    memo.set(memoKey, res);
    exact.set(memoKey, unit);
    return res;
  };
  return node(rootId);
}

/* ---------------- развёртка спецификации и потребность ----------------

   Развёртка отвечает на вопрос «сколько нужно, чтобы выпустить N штук»: спецификация задана на партию
   (`batchQty`), поэтому нормы умножаются на N / batch_qty — кратности партиям нет (как в УНФ).
   Режим полуфабриката задаёт строка BOM: `stock` — полуфабрикат выпускается отдельно и списывается со склада,
   `explode` — разворачивается до материалов и работ в том же выпуске.

   Потребность (`computeNeeds`) считается по развёртке с учётом остатков: нужно / доступно / дефицит.
   Недостающий полуфабрикат в режиме `stock` разворачивается дальше: на его дефицит считаются материалы и работы.
   Требования одного товара с разных уровней агрегируются и сравниваются с остатком один раз — остаток не списывается дважды. */

/** Материал в развёртке: сколько нужно на выпуск */
export interface ExplosionMaterial {
  productId: string;
  qty: string;
  unitCode?: string | null;
  /** Этап, на котором материал расходуется */
  stageId?: string | null;
  /** Расход подрядчику: услуга, которая входит в себестоимость, но со склада не списывается */
  expense?: boolean;
}

/** Работа в развёртке: часы на выпуск */
export interface ExplosionWork {
  operation: string;
  /** Операция (товар каталога) — у работы спецификации может быть своя операция */
  operationId?: string | null;
  workCenterId: string | null;
  hours: string;
  /** Часть hours, которая тратится один раз на запуск операции */
  setupHours?: string;
  /** Ставка за час из строки спецификации; пусто — ставка участка */
  rate: string | null;
  /** Фиксированная стоимость работы */
  fixedCost: string | null;
  /** Этап, на котором выполняется операция */
  stageId?: string | null;
}

/** Полуфабрикат в режиме `stock`: его списывают со склада, а если не хватает — выпускают */
export interface ExplosionSemi {
  itemId: string;
  name: string;
  /** Товар каталога полуфабриката — по нему смотрят остаток */
  productId: string | null;
  unitCode: string | null;
  /** Партия полуфабриката: его спецификация задана на неё */
  batchQty: string;
  /** Сколько полуфабрикатов нужно */
  qty: string;
  /** Этап, на котором расходуется полуфабрикат */
  stageId?: string | null;
  /** Разложение полуфабриката на одну партию — из него считается, чего не хватает */
  child: Explosion | null;
}

/** Выходной продукт разборки: сколько получается из исходного сырья */
export interface ExplosionOutput {
  productId: string;
  qty: string;
  unitCode?: string | null;
  /** Доля стоимости исходного товара, % (пусто — доли не заданы) */
  costShare?: string | null;
  /** Этап, на котором получается продукт */
  stageId?: string | null;
}

/** Возвратный отход: приходуется на склад отходов финальным этапом, в плановой себестоимости вычитается */
export interface ExplosionWaste {
  productId: string;
  qty: string;
  unitCode?: string | null;
  /** Учётная цена за единицу (берется из настройки «Цена отходов» или задаётся руками) */
  price?: string | null;
  /** Этап строки спецификации: по плану отходы приходует только финальный этап */
  stageId?: string | null;
}

/** Ветка развёртки: требования к материалам, работам и полуфабрикатам */
export interface Explosion {
  itemId: string;
  name: string;
  unitCode: string | null;
  batchQty: string;
  /** Количество изделия, на которое разложена ветка */
  qty: string;
  materials: ExplosionMaterial[];
  works: ExplosionWork[];
  semis: ExplosionSemi[];
  /** Выходные продукты разборки (у сборки пусто) */
  outputs: ExplosionOutput[];
  /** Возвратные отходы спецификации: приходуются финальным этапом, вычитаются из себестоимости */
  wastes: ExplosionWaste[];
}

/** Строка потребности: сколько нужно, сколько доступно и сколько не хватает */
export interface NeedLine {
  kind: 'material' | 'semi';
  /** Материал — товар каталога; полуфабрикат — его товар (может быть пустым) */
  productId: string | null;
  /** Полуфабрикат — продукция */
  itemId: string | null;
  qty: string;
  available: string;
  deficit: string;
  /** Сколько нужно выпустить (полуфабрикат) */
  produce: string;
}

/** Потребность в работах: часы на выпуск */
export interface NeedWork {
  operation: string;
  workCenterId: string | null;
  hours: string;
}

export interface Needs {
  materials: NeedLine[];
  semis: NeedLine[];
  works: NeedWork[];
}

/** Развёртка спецификации изделия на `qty` единиц. Полуфабрикат без спецификации считается пустым.
    Параметрическая спецификация: `items[rootId].params` — значения параметров изделия (формулы количества и условия строк),
    вложенной продукции передаются по совпадающим ключам */
export function explodeBom(items: BomItemInput[], rootId: string, qty: string): Explosion {
  const byId = new Map(items.map(i => [i.id, i]));
  const root = byId.get(rootId);
  if (!root) throw new Error(`Item ${rootId} not found`);
  const stack: string[] = [];

  /** Требования изделия на `units` единиц: строки спецификации заданы на партию, поэтому нормы умножаются на units / batchQty */
  /** `forcedStage` задан у развёрнутого «фантома»: его требования относятся к этапу строки-полуфабриката,
      а не к этапам другого вида производства */
  /** `override` — значения параметров вложенной продукции (по совпадающим ключам) */
  const node = (item: BomItemInput, units: Dec, forcedStage?: string | null, override?: Record<string, unknown> | null): Explosion => {
    if (stack.includes(item.id)) throw new BomCycleError([...stack.slice(stack.indexOf(item.id)), item.id]);
    const batchQty = dec(item.batchQty);
    if (batchQty <= 0n) throw new RangeError(`Batch quantity of "${item.name}" must be positive`);
    stack.push(item.id);
    const scale = div(units, batchQty);
    const keys = item.paramKeys ?? [];
    const params = override === undefined ? item.params : override;
    const materials: ExplosionMaterial[] = [];
    const works: ExplosionWork[] = [];
    const semis: ExplosionSemi[] = [];
    const outputs: ExplosionOutput[] = [];
    const wastes: ExplosionWaste[] = [];
    for (const l of item.lines) {
      // строка с ложным условием в состав не входит
      if (!lineEnabled(l, params, keys)) continue;
      // этап строки: у «фантома» — этап строки-полуфабриката, иначе этап самой строки спецификации
      const stage = forcedStage !== undefined ? forcedStage : (l.stageId ?? null);
      if (l.kind === 'material' || l.kind === 'expense') {
        // формула количества считается на партию, поэтому дальше домножается на тот же масштаб
        const q = mul(lineQty(l, params, keys), scale);
        materials.push({ productId: l.productId!, qty: fmt(withPct(q, dec(l.scrapPct)), 3), unitCode: l.unitCode ?? null, stageId: stage, ...(l.kind === 'expense' ? { expense: true } : {}) });
      } else if (l.kind === 'work') {
        const setup = units > 0n ? dec(l.setupHours) : 0n;
        works.push({ operation: l.operation ?? '', operationId: l.productId ?? null, workCenterId: l.workCenterId ?? null, hours: fmt(mul(dec(l.hours), scale) + setup, 3), ...(setup > 0n ? { setupHours: fmt(setup, 3) } : {}), rate: l.rate ?? null, fixedCost: l.qtyExpr?.trim() ? fmt(lineFixedCost(l, params, keys), 2) : (l.fixedCost ?? null), stageId: stage });
      } else if (l.kind === 'output') {
        // выходной продукт разборки: получается из исходного сырья, а не расходуется
        const q = mul(lineQty(l, params, keys), scale);
        outputs.push({ productId: l.productId!, qty: fmt(q, 3), unitCode: l.unitCode ?? null, costShare: l.costShare ?? null, stageId: stage });
      } else if (l.kind === 'waste') {
        // возвратный отход: приходуется на склад отходов финальным этапом; `scrapPct`, `costShare` не действуют
        const q = mul(lineQty(l, params, keys), scale);
        wastes.push({ productId: l.productId!, qty: fmt(q, 3), unitCode: l.unitCode ?? null, stageId: null });
      } else {
        const child = l.childItemId ? byId.get(l.childItemId) : undefined;
        if (!child) continue;
        const need = mul(lineQty(l, params, keys), scale);
        const childParams = passParams(params, child.paramKeys ?? []);
        if ((l.semiMode ?? 'stock') === 'explode') {
          // «Фантом»: полуфабрикат не лежит на складе — разворачиваем его материалы и работы в этот же выпуск.
          // Этапы полуфабриката — этапы другого вида производства, поэтому требования относятся к этапу строки-полуфабриката
          const cn = node(child, need, stage, childParams);
          materials.push(...cn.materials);
          works.push(...cn.works);
          semis.push(...cn.semis);
          outputs.push(...cn.outputs);
          wastes.push(...cn.wastes);
        } else {
          semis.push({ itemId: child.id, name: child.name, productId: child.productId ?? null, unitCode: child.unitCode ?? null, batchQty: child.batchQty, qty: fmt(need, 3), stageId: stage, child: node(child, dec(child.batchQty), undefined, childParams) });
        }
      }
    }
    stack.pop();
    return { itemId: item.id, name: item.name, unitCode: item.unitCode ?? null, batchQty: item.batchQty, qty: fmt(units, 3), materials, works, semis, outputs, wastes };
  };

  return node(root, dec(qty));
}

/** Потребность по развёртке с учётом остатков: `availability` — доступное количество по товару каталога (остаток минус резерв) */
export function computeNeeds(explosion: Explosion, availability: Record<string, string> | Map<string, string>): Needs {
  const avail = (productId: string): Dec => {
    const v = availability instanceof Map ? availability.get(productId) : availability[productId];
    return dec(v ?? '0');
  };
  /** Требования к материалам и работам: накапливаются по всем уровням, остаток сравнивается с суммой */
  const materials = new Map<string, Dec>();
  const works = new Map<string, { operation: string; workCenterId: string | null; hours: Dec }>();
  /** Сколько полуфабрикатов нужно и как он разложен */
  const semiNeed = new Map<string, Dec>();
  const semiRow = new Map<string, ExplosionSemi>();
  /** Сколько полуфабрикатов уже решили выпустить */
  const produced = new Map<string, Dec>();
  /** Сколько полуфабрикатов уже развернули в материалы и работы */
  const expanded = new Map<string, Dec>();

  const collect = (node: Explosion, scale: Dec, firstRun: boolean) => {
    // расходы подрядчику в потребность не входят: со склада они не списываются и закупаются как услуга
    for (const m of node.materials) {
      if (m.expense) continue;
      materials.set(m.productId, (materials.get(m.productId) ?? 0n) + mul(dec(m.qty), scale));
    }
    for (const w of node.works) {
      const key = `${w.operation}|${w.workCenterId ?? ''}`;
      const cur = works.get(key) ?? { operation: w.operation, workCenterId: w.workCenterId, hours: 0n };
      const setup = dec(w.setupHours);
      cur.hours += mul(dec(w.hours) - setup, scale) + (firstRun ? setup : 0n);
      works.set(key, cur);
    }
    for (const s of node.semis) {
      semiNeed.set(s.itemId, (semiNeed.get(s.itemId) ?? 0n) + mul(dec(s.qty), scale));
      if (!semiRow.has(s.itemId)) semiRow.set(s.itemId, s);
    }
  };

  // Раунды: сначала верхний уровень, потом — материалы и работы выпускаемого полуфабриката (на его дефицит)
  let queue: { node: Explosion; scale: Dec; firstRun: boolean }[] = [{ node: explosion, scale: dec('1'), firstRun: true }];
  while (queue.length) {
    const batch = queue;
    queue = [];
    for (const t of batch) collect(t.node, t.scale, t.firstRun);

    // Полуфабрикаты по товару каталога: их остаток общий, поэтому группируем по товару
    const byProduct = new Map<string, string[]>();
    for (const [itemId, row] of semiRow) {
      if (!row.productId) continue;
      byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), itemId]);
    }
    for (const [pid, ids] of byProduct) {
      // Остаток распределяем: сначала полуфабрикаты (готовый складской материал), потом сырьё
      let free = avail(pid);
      const unsat = new Map<string, Dec>();
      for (const id of ids) {
        const need = semiNeed.get(id) ?? 0n;
        const take = free < need ? free : need;
        free -= take;
        unsat.set(id, need - take);
      }
      const matNeed = materials.get(pid) ?? 0n;
      const matTake = free < matNeed ? free : matNeed;
      free -= matTake;
      // Дефицит по этому товару покрываем выпуском полуфабрикатов: их материалы и работы посчитаются следующим раундом
      let pool = matNeed - matTake;
      for (const id of ids) pool += unsat.get(id) ?? 0n;
      for (const id of ids) {
        const already = produced.get(id) ?? 0n;
        const want = (unsat.get(id) ?? 0n) - already;
        const take = want > 0n && pool > 0n ? (pool < want ? pool : want) : 0n;
        pool -= take;
        if (take > 0n) produced.set(id, already + take);
      }
    }
    // Полуфабрикат без товара каталога на склад не лежит — его нужно выпустить целиком
    for (const [id, row] of semiRow) {
      if (row.productId) continue;
      const need = semiNeed.get(id) ?? 0n;
      const already = produced.get(id) ?? 0n;
      if (need > already) produced.set(id, need);
    }
    // Новое к производству — разворачиваем его спецификацию на этот объём (разложение ребёнка сделано на одну партию)
    for (const [id, qty] of produced) {
      const row = semiRow.get(id);
      if (!row?.child) continue;
      const done = expanded.get(id) ?? 0n;
      if (qty <= done) continue;
      expanded.set(id, qty);
      queue.push({ node: row.child, scale: div(qty - done, dec(row.batchQty)), firstRun: done === 0n });
    }
  }

  const lines = (kind: NeedLine['kind'], id: string, productId: string | null, need: Dec, produceQty: Dec): NeedLine => {
    const available = productId ? avail(productId) : 0n;
    const deficit = need > available ? need - available : 0n;
    return { kind, productId, itemId: kind === 'semi' ? id : null, qty: fmt(need, 3), available: fmt(available, 3), deficit: fmt(deficit, 3), produce: fmt(produceQty, 3) };
  };

  return {
    materials: [...materials.entries()].map(([pid, need]) => lines('material', pid, pid, need, 0n)),
    semis: [...semiNeed.entries()].map(([id, need]) => lines('semi', id, semiRow.get(id)?.productId ?? null, need, produced.get(id) ?? 0n)),
    works: [...works.values()].map(w => ({ operation: w.operation, workCenterId: w.workCenterId, hours: fmt(w.hours, 3) })),
  };
}

/** Цена материала по источнику из настройки воркспейса. Нулевая цена считается незаданной (null): материал помечается как не оценённый.
    avg_cost — средняя себестоимость склада (взвешенная остатком по складам, `loadAvgCosts` в packages/db); пока товара нет на складах
    (avgCost пуст), берётся закупочная цена */
export function resolveMaterialPrice(source: MaterialPriceSource, p: { price?: string | null; purchasePrice?: string | null }, avgCost?: string | null): string | null {
  const pick = source === 'price' ? p.price : source === 'avg_cost' ? (avgCost ?? p.purchasePrice) : p.purchasePrice;
  return pick !== null && pick !== undefined && dec(pick) > 0n ? pick : null;
}

/* ---------------- разборка: распределение стоимости по выходным продуктам ----------------

   У разборки стоимость исходного товара (плюс работы и накладные) делится между выходными продуктами.
   База распределения: доли стоимости из спецификации (сумма ровно 100 %); если доли не заданы — цена продажи
   выходного продукта × количество; если цен нет — количество. Остаток округления уходит на последнюю строку. */

/** Выходной продукт разборки */
export interface DisassemblyOutput {
  productId: string;
  qty: string;
  /** Доля стоимости исходного товара, % (пусто — доли не заданы) */
  costShare?: string | null;
  /** Цена продажи выходного продукта (база распределения, когда доли не заданы) */
  price?: string | null;
}

/** Ошибка долей стоимости: заданы не у всех выходов или их сумма не 100 % */
export class DisassemblyShareError extends Error {
  constructor(
    message: string,
    public code: 'share_incomplete' | 'share_sum',
  ) {
    super(message);
    this.name = 'DisassemblyShareError';
  }
}

/** Проверка долей стоимости: если задана хоть одна — заданы все, и сумма ровно 100 % */
export function checkCostShares(outputs: { costShare?: string | null }[]): void {
  const set = outputs.filter(o => o.costShare !== null && o.costShare !== undefined && o.costShare !== '');
  if (!set.length) return;
  if (set.length !== outputs.length) throw new DisassemblyShareError('If a cost share is set, it must be set for every output', 'share_incomplete');
  const sum = outputs.reduce((s, o) => s + dec(o.costShare ?? '0'), 0n);
  if (sum !== dec('100')) throw new DisassemblyShareError('The cost shares must add up to 100%', 'share_sum');
}

/** База распределения по каждому выходу: доли стоимости, иначе цена × количество, иначе количество */
export function outputBases(outputs: DisassemblyOutput[]): Dec[] {
  const anyShare = outputs.some(o => o.costShare !== null && o.costShare !== undefined && o.costShare !== '');
  if (anyShare) {
    checkCostShares(outputs);
    return outputs.map(o => dec(o.costShare ?? '0'));
  }
  const priced = outputs.map(o => mul(dec(o.price ?? '0'), dec(o.qty)));
  if (priced.length && priced.every(v => v > 0n)) return priced;
  return outputs.map(o => dec(o.qty));
}

/** Распределение стоимости разборки по выходным продуктам: остаток округления — на последней строке,
    сумма результата равна распределяемой сумме */
export function allocateDisassembly(total: Dec, outputs: DisassemblyOutput[]): { productId: string; qty: string; amount: Dec }[] {
  const bases = outputBases(outputs);
  const { allocations } = distributeOverhead(total, outputs.map((_o, i) => ({ key: String(i), base: bases[i]! })));
  return outputs.map((o, i) => ({ productId: o.productId, qty: o.qty, amount: allocations.find(a => a.key === String(i))?.amount ?? 0n }));
}

/* ---------------- себестоимость выпуска ----------------

   Себестоимость партии выпуска: материалы и полуфабрикаты (по факту или по плану) + работы + накладные.
   План и факт считает одна функция: для факта заполняется actualCost, для плана — unitCost. */

/** Строка состава выпуска: материал, полуфабрикат, работа или расход */
export interface ProductionCostLine {
  kind: 'material' | 'semi' | 'work' | 'expense';
  /** Количество (материал, полуфабрикат) */
  qty: string;
  /** Себестоимость единицы (материал, полуфабрикат) */
  unitCost?: string | null;
  /** Часы работы */
  hours?: string | null;
  /** Ставка за час */
  rate?: string | null;
  /** Фиксированная стоимость работы */
  fixedCost?: string | null;
  /** Фактическая стоимость строки: если задана, плановая не используется */
  actualCost?: string | null;
}

/** Себестоимость состава выпуска: материалы, работы, накладные и итог */
export interface ProductionCost {
  materials: string;
  works: string;
  overhead: string;
  total: string;
}

/** Себестоимость состава выпуска. Расходы (expense) входят в прямые затраты, как материалы; накладные —
    процент от прямых затрат (материалы + работы + расходы), как в computeBomCost */
export function computeProductionCost(lines: ProductionCostLine[], overheadPct: string | number): ProductionCost {
  let materials = 0n;
  let works = 0n;
  for (const l of lines) {
    if (l.kind === 'work') {
      works += add(mul(dec(l.hours ?? '0'), dec(l.rate ?? '0')), dec(l.fixedCost ?? '0'));
      continue;
    }
    const actual = l.actualCost ?? null;
    materials += actual !== null && actual !== undefined ? dec(actual) : mul(dec(l.qty), dec(l.unitCost ?? '0'));
  }
  const overhead = pctOf(materials + works, dec(overheadPct));
  return { materials: fmt(materials), works: fmt(works), overhead: fmt(overhead), total: fmt(materials + works + overhead) };
}

/* ---------------- версии спецификаций и аналоги ---------------- */

export interface BomVersionCandidate {
  id: string;
  validFrom?: string | null;
  validTo?: string | null;
  isInvalid?: boolean;
  archivedAt?: unknown | null;
  createdAt?: string | Date | number | null;
}

/** Выбор действующей версии спецификации на дату (YYYY-MM-DD):
    - недействительные (isInvalid) и архивные (archivedAt) пропускаются;
    - дата должна попадать в [validFrom, validTo] (пустые границы — без ограничения);
    - при нескольких совпадениях приоритет у версии с более поздним validFrom, затем с заданным validTo. */
export function selectBomForDate<T extends BomVersionCandidate>(boms: readonly T[], date: string): T | null {
  const active = boms.filter(b => {
    if (b.isInvalid || b.archivedAt != null) return false;
    if (b.validFrom && date < b.validFrom) return false;
    if (b.validTo && date > b.validTo) return false;
    return true;
  });
  if (!active.length) return null;
  const ts = (v: string | Date | number | null | undefined): number => {
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    return new Date(v).getTime() || 0;
  };
  return [...active].sort((a, b) => {
    const af = a.validFrom ?? '';
    const bf = b.validFrom ?? '';
    if (af !== bf) return bf.localeCompare(af);
    const aBounded = a.validTo ? 1 : 0;
    const bBounded = b.validTo ? 1 : 0;
    if (aBounded !== bBounded) return bBounded - aBounded;
    if (a.validTo && b.validTo && a.validTo !== b.validTo) return a.validTo.localeCompare(b.validTo);
    return ts(b.createdAt) - ts(a.createdAt);
  })[0]!;
}

export interface SubstituteSpec {
  substituteProductId: string;
  /** Сколько единиц аналога заменяет 1 единицу основного материала */
  ratio: string;
  /** Приоритет подбора (меньше — выше) */
  priority: number;
  note?: string | null;
}

export interface SubstituteAllocation {
  substituteProductId: string;
  ratio: string;
  priority: number;
  /** Сколько основного материала закрыто этим аналогом */
  originalCoveredQty: string;
  /** Сколько единиц аналога требуется списать */
  substituteQty: string;
}

export interface SubstituteResolution {
  /** Сколько дефицита основного материала удалось закрыть аналогами */
  covered: string;
  /** Оставшийся непокрытый дефицит основного материала */
  remainingDeficit: string;
  allocations: SubstituteAllocation[];
}

/** Подбор аналогов для закрытия дефицита материала по приоритетам и свободным остаткам (decimal.ts, без float) */
export function resolveSubstitutes(
  deficit: string,
  substitutes: readonly SubstituteSpec[],
  freeStockByProduct: ReadonlyMap<string, string> | Record<string, string>,
): SubstituteResolution {
  const target = dec(deficit);
  if (target <= 0n) return { covered: fmt(0n, 3), remainingDeficit: fmt(0n, 3), allocations: [] };

  const getFree = (id: string): Dec => {
    const raw = freeStockByProduct instanceof Map ? freeStockByProduct.get(id) : (freeStockByProduct as Record<string, string | undefined>)[id];
    const d = dec(raw ?? '0');
    return d > 0n ? d : 0n;
  };

  const sorted = [...substitutes].sort((a, b) => a.priority - b.priority);
  const allocations: SubstituteAllocation[] = [];
  let remaining = target;

  for (const s of sorted) {
    if (remaining <= 0n) break;
    const ratio = dec(s.ratio);
    if (ratio <= 0n) continue;
    const free = getFree(s.substituteProductId);
    if (free <= 0n) continue;

    // Сколько основного материала может покрыть свободный остаток аналога
    const canCover = div(free, ratio);
    if (canCover <= 0n) continue;

    const fullCover = canCover >= remaining;
    const coverOriginal = fullCover ? remaining : canCover;
    const usedSub = fullCover ? mul(remaining, ratio) : free;
    if (coverOriginal <= 0n || usedSub <= 0n) continue;

    allocations.push({
      substituteProductId: s.substituteProductId,
      ratio: s.ratio,
      priority: s.priority,
      originalCoveredQty: fmt(coverOriginal, 3),
      substituteQty: fmt(usedSub, 3),
    });
    remaining -= coverOriginal;
  }

  const covered = target - remaining;
  return {
    covered: fmt(covered > 0n ? covered : 0n, 3),
    remainingDeficit: fmt(remaining > 0n ? remaining : 0n, 3),
    allocations,
  };
}
