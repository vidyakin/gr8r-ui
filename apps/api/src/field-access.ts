import { getTableColumns, getTableName, type SQLWrapper } from 'drizzle-orm';
import { PgDialect, type PgColumn } from 'drizzle-orm/pg-core';
import { loadFieldAccess, myPositions, resolveMemberDepartmentTreeIds, SYSTEM_TABLES, systemFieldTables, type Db, type Tx } from '@erp/db';
import { assertNoHiddenFieldWrite, hiddenSystemFieldNames, hidesDocumentAmounts, splitFieldKey } from '@erp/shared';
import type { Ctx } from './crud';
import { AppError } from './errors';

type Access = Awaited<ReturnType<typeof loadFieldAccess>>;
const byRequest = new WeakMap<Ctx['c'], Promise<Access>>();

function fieldAccessOf(ctx: Ctx): Promise<Access> {
  let access = byRequest.get(ctx.c);
  if (!access) {
    access = loadFieldAccess(ctx.db, ctx.memberId, ctx.role, ctx.workspaceId);
    byRequest.set(ctx.c, access);
  }
  return access;
}

export async function hiddenFieldsOf(ctx: Ctx) {
  return (await fieldAccessOf(ctx)).hiddenFields;
}

export async function readOnlyFieldsOf(ctx: Ctx) {
  return (await fieldAccessOf(ctx)).readOnlyFields;
}

const scopeByRequest = new WeakMap<Ctx['c'], Promise<{ recordScope: 'all' | 'department' | 'own'; allowedDepartmentIds?: string[] }>>();

/** Область видимости записей (all / department / own) и дерево доступных подразделений (кеш на запрос) */
export function recordScopeOf(ctx: Ctx): Promise<{ recordScope: 'all' | 'department' | 'own'; allowedDepartmentIds?: string[] }> {
  let cached = scopeByRequest.get(ctx.c);
  if (!cached) {
    cached = (async () => {
      if (ctx.role === 'owner' || ctx.role === 'admin') return { recordScope: 'all' as const };
      const pos = await myPositions(ctx.db, ctx.memberId, ctx.role);
      if (pos.recordScope === 'department') {
        const allowedDepartmentIds = await resolveMemberDepartmentTreeIds(ctx.db, ctx.memberId);
        return { recordScope: 'department' as const, allowedDepartmentIds };
      }
      return { recordScope: pos.recordScope };
    })();
    scopeByRequest.set(ctx.c, cached);
  }
  return cached;
}

export function requireVisibleFields(forbidden: readonly string[]) {
  if (forbidden.length) throw fieldForbidden();
}

const fieldForbidden = () => new AppError(403, 'field_forbidden', 'This operation requires access to a restricted field');

export async function assertFieldWrite(ctx: Ctx, entity: string, payload: unknown) {
  requireVisibleFields(assertNoHiddenFieldWrite(entity, payload, await readOnlyFieldsOf(ctx)));
}

const dialect = new PgDialect();
const word = /[a-z_][a-z0-9_$]*/gi;
const references = (sql: string) => new Set((sql.toLowerCase().match(word) ?? []));

/** Фильтры и порядок списка не должны выдавать значения через состав или порядок результатов. */
export async function assertFieldFilters(ctx: Ctx, entity: string, ...conditions: (SQLWrapper | undefined)[]) {
  const table = systemFieldTables.get(entity);
  if (!table) return;
  const hidden = hiddenSystemFieldNames(entity, await hiddenFieldsOf(ctx));
  if (!hidden.size) return;
  const columns = getTableColumns(table);
  const blocked = [...hidden].map(key => columns[key]?.name.toLowerCase()).filter(name => name !== undefined);
  for (const condition of conditions) {
    if (!condition) continue;
    const names = references(dialect.sqlToQuery(condition.getSQL()).sql);
    if (blocked.some(name => names.has(name))) throw fieldForbidden();
  }
}

export async function visibleSearchColumns(ctx: Ctx, entity: string, columns: readonly PgColumn[]) {
  const hidden = hiddenSystemFieldNames(entity, await hiddenFieldsOf(ctx));
  const table = systemFieldTables.get(entity);
  if (!table || !hidden.size) return columns;
  const byKey = getTableColumns(table);
  const denied = new Set([...hidden].map(key => byKey[key]));
  return columns.filter(column => !denied.has(column));
}

interface FieldQueryGuard {
  read: Map<string, Set<string>>;
  write: Map<string, Set<string>>;
  rejected: boolean;
}

const guards = new WeakMap<Ctx['c'], FieldQueryGuard>();

function restrictedColumns(keys: readonly string[], reading: boolean) {
  const names = new Map<string, Set<string>>();
  const add = (table: string, columns: Iterable<string>) => {
    const set = names.get(table) ?? new Set<string>();
    for (const column of columns) set.add(column);
    names.set(table, set);
  };
  for (const key of keys) {
    const field = splitFieldKey(key);
    if (!field) continue;
    if (field.kind === 'custom') {
      const table = SYSTEM_TABLES[field.entity];
      add(table ?? 'records', [table ? 'custom' : 'data']);
      continue;
    }
    const table = systemFieldTables.get(field.entity);
    if (!table) continue;
    const columns = getTableColumns(table);
    const fields = reading ? hiddenSystemFieldNames(field.entity, [key]) : new Set([field.field]);
    add(getTableName(table), [...fields].flatMap(field => columns[field] ? [columns[field].name.toLowerCase()] : []));
    // Снимки строк КП и макеты печати содержат копии данных исходных таблиц.
    if (reading && ['document', 'document_line'].includes(field.entity)) add('document_variants', ['lines', 'total', 'amount_net', 'vat_total']);
  }
  if (reading && hidesDocumentAmounts(keys)) {
    const table = systemFieldTables.get('document')!;
    const columns = getTableColumns(table);
    const fields = hiddenSystemFieldNames('document', keys);
    add(getTableName(table), [...fields].flatMap(field => columns[field] ? [columns[field].name] : []));
  }
  return names;
}

/** Разрешение только для обработчиков, у которых проверены входные поля и все проекции этих таблиц. */
export function allowFieldQueries(ctx: Ctx, entities: readonly string[], operation: 'read' | 'write' = 'read') {
  const guard = guards.get(ctx.c);
  if (!guard) return;
  for (const entity of entities) {
    const table = systemFieldTables.get(entity);
    const name = table ? getTableName(table) : entity;
    guard[operation].delete(name);
  }
}

/** Страховка для составных маршрутов без явной проекции, в том числе для SQL в доменных сервисах. */
export async function guardFieldQueries(ctx: Ctx, tx: Tx, db: Db) {
  const { permissions } = await fieldAccessOf({ ...ctx, db });
  const read = restrictedColumns(permissions.hiddenFields, true);
  const write = restrictedColumns(permissions.readOnlyFields, false);
  if (!read.size && !write.size) return { tx, assertAllowed: () => {} };
  const guard: FieldQueryGuard = { read, write, rejected: false };
  guards.set(ctx.c, guard);
  const check = (sql: string) => {
    const names = references(sql);
    const wholeRow = sql.replace(/\bcount\(\s*\*\s*\)/gi, '').includes('*')
      || ['row_to_json', 'to_jsonb', 'json_agg', 'jsonb_agg', 'array_agg'].some(fn => names.has(fn));
    const readsRestricted = [...read].some(([table, columns]) =>
      names.has(table) && (wholeRow || [...columns].some(column => names.has(column))));
    const mutation = sql.match(/\b(?:insert\s+into|update|merge\s+into|truncate(?:\s+table)?)\s+((?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?[a-z_][a-z0-9_]*"?)/gi) ?? [];
    const writesRestricted = [...write].some(([table, columns]) =>
      mutation.some(target => references(target).has(table)) && (sql.includes('*') || [...columns].some(column => names.has(column))));
    if (!readsRestricted && !writesRestricted) return;
    guard.rejected = true;
    throw fieldForbidden();
  };
  const wrap = (client: Tx): Tx => new Proxy(client, {
    apply(target, self, args) {
      if (Array.isArray(args[0])) check(args[0].join(' '));
      return Reflect.apply(target, self, args);
    },
    get(target, key) {
      if (key === 'unsafe') return (sql: string, ...args: unknown[]) => {
        check(sql);
        return Reflect.apply(target.unsafe, target, [sql, ...args]);
      };
      if (key === 'savepoint') return (...args: unknown[]) => {
        const fn = args.pop() as (inner: Tx) => unknown;
        return Reflect.apply(target.savepoint, target, [...args, (inner: Tx) => fn(wrap(inner))]);
      };
      return Reflect.get(target, key);
    },
  });
  return {
    tx: wrap(tx),
    assertAllowed: () => { if (guard.rejected) throw fieldForbidden(); },
  };
}

export async function hasFieldReadRestrictions(ctx: Ctx) {
  return (await fieldAccessOf(ctx)).permissions.hiddenFields.length > 0;
}

export function allowDocumentProjection(ctx: Ctx) {
  allowFieldQueries(ctx, ['document', 'document_line', 'document_variants']);
}

export async function assertDocumentFieldWrite(ctx: Ctx, payload: Record<string, unknown>, replace: boolean) {
  await assertFieldWrite(ctx, 'document', payload);
  const readOnly = await readOnlyFieldsOf(ctx);
  if (replace && Array.isArray(payload.lines)) {
    requireVisibleFields(readOnly.filter(key => key.startsWith('field:document_line.')));
  }
  allowDocumentProjection(ctx);
  allowFieldQueries(ctx, ['document', 'document_line'], 'write');
}

/** Печатные формы содержат исходные реквизиты и суммы, включая PDF из очереди. */
export async function assertDocumentPrintAccess(ctx: Ctx) {
  const hidden = await hiddenFieldsOf(ctx);
  const exact = (await fieldAccessOf(ctx)).permissions.hiddenFields;
  requireVisibleFields(exact);
  requireVisibleFields(hidden.filter(key => key === 'document.total'
    || key === 'company.requisites'
    || key === 'company.bankAccounts'
    || key.startsWith('custom:document.')
    || key.startsWith('custom:company.')));
}
