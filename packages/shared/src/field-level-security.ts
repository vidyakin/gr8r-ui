import type { Role } from './constants';

export interface FieldPermission {
  fieldKey: string;
  canRead: boolean;
  canWrite: boolean;
}

export interface FieldAccess {
  hiddenFields: string[];
  readOnlyFields: string[];
}

export interface FieldCatalogEntity {
  key: string;
  name?: string;
  fields: { key: string; name: string; label?: string }[];
}

// Ключи варианта (а) остаются отдельными группами. field: обозначает конкретное системное поле.
export const systemFieldKey = (entity: string, field: string) => `field:${entity}.${field}`;
export const customFieldKey = (entity: string, field: string) => `custom:${entity}.${field}`;

export function splitFieldKey(key: string) {
  const [kind, path] = key.split(':');
  if ((kind !== 'field' && kind !== 'custom') || !path) return undefined;
  const [entity, field] = path.split('.');
  if (entity && field) return { kind, entity, field };
}

/** Как и для скрытых полей должностей, достаточно разрешения одной должности на каждую операцию. */
export function effectiveFieldPermissions(role: Role, positions: readonly (readonly FieldPermission[])[]): FieldAccess {
  const access: FieldAccess = { hiddenFields: [], readOnlyFields: [] };
  if (role === 'owner' || role === 'admin' || !positions.length) return access;
  const remaining = new Map(positions[0]!.map(p => [p.fieldKey, { ...p }]));
  for (const permissions of positions.slice(1)) {
    const current = new Map(permissions.map(p => [p.fieldKey, p]));
    for (const [key, p] of remaining) {
      const next = current.get(key);
      if (!next) remaining.delete(key);
      else {
        p.canRead ||= next.canRead;
        p.canWrite ||= next.canWrite;
      }
    }
  }
  for (const p of remaining.values()) {
    if (!p.canRead) access.hiddenFields.push(p.fieldKey);
    if (!p.canWrite) access.readOnlyFields.push(p.fieldKey);
  }
  return access;
}
