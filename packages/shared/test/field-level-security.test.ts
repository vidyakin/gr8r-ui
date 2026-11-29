import { expect, test } from 'bun:test';
import { assertNoHiddenFieldWrite, effectiveFieldPermissions, maskEventFields, maskFields, type FieldPermission } from '../src';

const rule = (fieldKey: string, canRead: boolean, canWrite: boolean): FieldPermission => ({ fieldKey, canRead, canWrite });

test('positions grant read and write independently; a missing rule grants both', () => {
  const description = 'field:task.description';
  const priority = 'field:task.priority';
  const first = [rule(description, true, false), rule(priority, false, false)];
  const second = [rule(description, false, true), rule(priority, true, false)];
  expect(effectiveFieldPermissions('member', [first])).toEqual({ hiddenFields: [priority], readOnlyFields: [description, priority] });
  expect(effectiveFieldPermissions('member', [first, second])).toEqual({ hiddenFields: [], readOnlyFields: [priority] });
  for (const [role, positions] of [['admin', [first]], ['owner', [first]], ['member', [first, []]], ['member', []]] as const) {
    expect(effectiveFieldPermissions(role, positions)).toEqual({ hiddenFields: [], readOnlyFields: [] });
  }
  expect(first[0]).toEqual(rule(description, true, false));
});

test('exact keys omit source fields and derivatives and reject only explicit writes', () => {
  const hidden = ['field:task.description', 'custom:task.internal'];
  const task = { title: 'Work', description: 'Private', custom: { internal: 1, public: 2 } };
  expect(maskFields('task', task, hidden) as Record<string, unknown>).toEqual({ title: 'Work', custom: { public: 2 } });
  expect(maskEventFields('task', { record: task, changes: { description: { from: 'a', to: 'b' } } }, hidden))
    .toEqual({ record: { title: 'Work', custom: { public: 2 } }, changes: {} });
  expect(assertNoHiddenFieldWrite('task', { description: null, custom: { public: 2 } }, hidden)).toEqual([hidden[0]!]);
  expect(assertNoHiddenFieldWrite('project', task, hidden)).toEqual([]);
  expect(task.description).toBe('Private');
});

test('document line permissions apply to nested lines and computed totals', () => {
  const hidden = ['field:document_line.price'];
  const doc = { comment: 'Public', total: '12', totals: { total: '12' }, lines: [{ qty: '1', price: '12', total: '12' }] };
  expect(maskFields('document', doc, hidden) as Record<string, unknown>).toEqual({ comment: 'Public', lines: [{ qty: '1' }] });
  expect(assertNoHiddenFieldWrite('document', doc, hidden)).toEqual(hidden);
  expect(assertNoHiddenFieldWrite('document', { comment: 'ok' }, hidden)).toEqual([]);
});
