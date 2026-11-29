import { systemFieldKey } from './field-level-security';

const SYSTEM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'deal.amount': ['amount', 'weighted', 'weightedAmount'],
  'deal.probability': ['probability', 'weighted', 'weightedAmount'],
  'contact.phone': ['phone'],
  'contact.email': ['email'],
  'lead.phone': ['phone', 'phoneNorm'],
  'lead.email': ['email', 'emailNorm'],
  'company.requisites': ['country', 'requisites', 'kind', 'inn', 'kpp', 'ogrn', 'legalAddress', 'actualAddress'],
  'company.bankAccounts': ['bankAccounts'],
  'document.total': ['total', 'amountNet', 'amountVat', 'vatTotal', 'net', 'vat', 'vatAmount', 'price', 'amount', 'cost', 'costTotal', 'serviceCost', 'payment', 'sum', 'totals', 'loyalty', 'discount', 'grossProfit', 'revenue'],
};

const DOCUMENT_CHILDREN = ['lines', 'variants', 'children', 'basedOn', 'derived', 'related', 'relatedDocuments', 'documents'] as const;
const DOCUMENT_AMOUNTS = ['total', 'amountNet', 'vatTotal'] as const;
const LINE_AMOUNTS = ['unitQty', 'qty', 'unitFactor', 'price', 'vatRate', 'vatAmount', 'discountPct', 'net', 'total'] as const;
const REQUISITES_MIRRORS = ['inn', 'kpp', 'ogrn', 'kind', 'legalAddress', 'actualAddress'] as const;

export function hidesDocumentAmounts(hiddenFields: readonly string[]): boolean {
  return hiddenFields.includes('document.total')
    || DOCUMENT_AMOUNTS.some(field => hiddenFields.includes(systemFieldKey('document', field)))
    || LINE_AMOUNTS.some(field => hiddenFields.includes(systemFieldKey('document_line', field)));
}

export function hiddenSystemFieldNames(entity: string, hiddenFields: readonly string[]): Set<string> {
  const prefix = `field:${entity}.`;
  const names = new Set<string>();
  for (const key of hiddenFields) {
    if (key.startsWith(prefix)) {
      const name = key.slice(prefix.length);
      names.add(name);
      for (const alias of SYSTEM_FIELDS[`${entity}.${name}`] ?? []) names.add(alias);
      if (entity === 'document' && name === 'amountNet') names.add('net');
      if (entity === 'document' && name === 'vatTotal') names.add('vat');
    } else if (key.startsWith(`${entity}.`)) {
      for (const name of SYSTEM_FIELDS[key] ?? []) names.add(name);
    }
  }
  if (entity === 'document' && hidesDocumentAmounts(hiddenFields)) {
    for (const name of SYSTEM_FIELDS['document.total']!) names.add(name);
  }
  if (entity === 'company' || entity === 'organization') {
    if (REQUISITES_MIRRORS.some(field => names.has(field))) names.add('requisites');
    if (names.has('requisites') && hiddenFields.includes(systemFieldKey(entity, 'requisites'))) {
      for (const field of REQUISITES_MIRRORS) names.add(field);
    }
  }
  if (entity === 'document_line' && (names.has('qty') || names.has('unitFactor'))) {
    for (const name of ['unitQty', 'shipped', 'planned', 'returned', 'kitItems']) names.add(name);
  }
  return names;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function project<T extends object>(entity: string, row: T, hiddenFields: readonly string[]): T {
  const result = { ...row } as Record<string, unknown>;
  for (const name of hiddenSystemFieldNames(entity, hiddenFields)) delete result[name];
  const prefix = `custom:${entity}.`;
  for (const key of hiddenFields) {
    if (key.startsWith(prefix)) {
      for (const container of ['custom', 'data']) {
        const values = record(result[container]);
        const name = key.slice(prefix.length);
        if (!values || !Object.hasOwn(values, name)) continue;
        const copy = { ...values };
        delete copy[name];
        result[container] = copy;
      }
    }
  }
  if (entity === 'document') {
    for (const key of DOCUMENT_CHILDREN) {
      const value = result[key];
      if (Array.isArray(value)) {
        result[key] = value.map((child: unknown) => {
          const nested = record(child);
          if (!nested) return child;
          const projected = key === 'lines' ? project('document_line', nested, hiddenFields) : nested;
          if (key === 'lines' && hiddenFields.some(key => key.startsWith('field:document_line.')) && hidesDocumentAmounts(hiddenFields)) {
            const { kitItems: _, ...line } = projected;
            return project(entity, line, hiddenFields);
          }
          return project(entity, projected, hiddenFields);
        });
      } else {
        const nested = record(value);
        if (nested) result[key] = project(entity, nested, hiddenFields);
      }
    }
    const counterparty = record(result.counterparty);
    if (counterparty) result.counterparty = project('company', counterparty, hiddenFields);
    if (hiddenFields.includes(systemFieldKey('company', 'name'))) delete result.counterpartyName;
    if (hiddenFields.includes(systemFieldKey('organization', 'name'))) delete result.organizationName;
    if (hiddenFields.includes(systemFieldKey('warehouse', 'name'))) {
      delete result.warehouseName;
      delete result.targetWarehouseName;
    }
  }
  // Сохраняем форму типизированного клиента. Ограничения чтения учитывает useHiddenFields.
  return result as T;
}

export function maskFields<T extends object>(entity: string, row: T, hiddenFields: readonly string[]): T {
  return hiddenFields.length ? project(entity, row, hiddenFields) : row;
}

export function maskRows<T extends object>(entity: string, rows: T[], hiddenFields: readonly string[]): T[] {
  return hiddenFields.length ? rows.map(row => maskFields(entity, row, hiddenFields)) : rows;
}

export function assertNoHiddenFieldWrite(entity: string, payload: unknown, hiddenFields: readonly string[]): string[] {
  const body = record(payload);
  if (!body) return [];
  const prefix = `custom:${entity}.`;
  const systemPrefix = `field:${entity}.`;
  const has = (obj: Record<string, unknown> | undefined, key: string) => !!obj && Object.hasOwn(obj, key) && obj[key] !== undefined;
  return hiddenFields.filter(key => {
    if (key.startsWith(prefix)) {
      const name = key.slice(prefix.length);
      return has(record(body.custom), name) || has(record(body.data), name) || (entity === 'record' && has(body, name));
    }
    if (key.startsWith(systemPrefix)) {
      const field = key.slice(systemPrefix.length);
      if (has(body, field)) return true;
      if (entity === 'lead' && field === 'phoneNorm') return has(body, 'phone');
      if (entity === 'lead' && field === 'emailNorm') return has(body, 'email');
      if ((entity === 'company' || entity === 'organization') && REQUISITES_MIRRORS.some(name => name === field)) {
        return has(record(body.requisites), field);
      }
      if ((entity === 'company' || entity === 'organization') && field === 'requisites') {
        return REQUISITES_MIRRORS.some(name => has(body, name));
      }
      return entity === 'document' && DOCUMENT_AMOUNTS.some(name => name === field)
        && ['lines', 'priceKindId', 'priceIncludesVat'].some(name => has(body, name));
    }
    const linePrefix = 'field:document_line.';
    if (entity === 'document' && key.startsWith(linePrefix)) {
      const field = key.slice(linePrefix.length);
      return Array.isArray(body.lines) && body.lines.some(line => {
        const row = record(line);
        return has(row, field) || (field === 'qty' && has(row, 'unitQty'))
          || (['net', 'vatAmount', 'total'].includes(field) && has(row, 'price'));
      });
    }
    if (!key.startsWith(`${entity}.`)) return false;
    const names = SYSTEM_FIELDS[key] ?? [];
    if (names.some(name => has(body, name))) return true;
    return key === 'document.total' && ['lines', 'priceKindId', 'priceIncludesVat'].some(name => has(body, name));
  });
}

/** Снимки и патчи в журнале остаются полными для системных потребителей. */
export function maskEventFields(entity: string, payload: Record<string, unknown>, hiddenFields: readonly string[]): Record<string, unknown> {
  if (!hiddenFields.length) return payload;
  const snapshot = maskFields(entity, payload, hiddenFields);
  const row = record(payload.record);
  if (row) snapshot.record = maskFields(entity, row, hiddenFields);
  const data = record(payload.data);
  if (data) snapshot.data = maskFields(entity, { data }, hiddenFields).data;
  const delta = record(payload.changes);
  if (delta) {
    const changes = entity === 'record' || typeof payload.entityKey === 'string'
      ? maskFields(entity, { data: delta }, hiddenFields).data
      : maskFields(entity, delta, hiddenFields);
    const custom = record(delta.custom);
    if (custom) {
      const filtered = { ...custom };
      for (const key of ['from', 'to']) {
        const values = record(custom[key]);
        if (values) filtered[key] = maskFields(entity, { custom: values }, hiddenFields).custom;
      }
      snapshot.changes = { ...changes, custom: filtered };
    } else {
      snapshot.changes = changes;
    }
  }
  return snapshot;
}

