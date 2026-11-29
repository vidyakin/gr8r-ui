import { beforeAll, expect, test } from 'bun:test';
import type { FieldPermission } from '@erp/shared';
import { addMember, Client, type Res } from './helpers';

const owner = new Client();
const other = new Client();
let member: Client;
let admin: Client;
let memberId: string;
let taskId: string;
let companyId: string;
let documentId: string;
let recordId: string;

const rule = (fieldKey: string, canRead: boolean, canWrite: boolean): FieldPermission => ({ fieldKey, canRead, canWrite });

function checked(response: Res, status = 200) {
  if (response.status !== status) throw new Error(`Expected ${status}, received ${response.status}: ${JSON.stringify(response.body)}`);
  return response.body;
}

async function setRights(...fieldPermissions: FieldPermission[][]) {
  const positionIds = [];
  for (const [index, rules] of fieldPermissions.entries()) {
    const position = checked(await owner.post('/positions', { name: `Rule ${crypto.randomUUID()} ${index}`, fieldPermissions: rules }), 201);
    expect(position.fieldPermissions).toHaveLength(rules.length);
    positionIds.push(position.id);
  }
  checked(await owner.put(`/positions/by-member/${memberId}`, { positionIds }));
  return positionIds;
}

beforeAll(async () => {
  await owner.signup();
  await other.signup();
  member = await addMember(owner);
  admin = await addMember(owner, 'admin');
  memberId = checked(await member.get('/positions/me')).memberId;
  const project = await owner.project();
  taskId = (await owner.task(project.id, 'Public title', { description: 'private task note' })).id;
  companyId = checked(await owner.post('/companies', { name: 'FLS company', city: 'PrivateCity', website: 'https://example.test' }), 201).id;
  const productId = checked(await owner.post('/products', { name: 'FLS product', price: 12 }), 201).id;
  documentId = checked(await owner.post('/documents', { type: 'quote', counterpartyId: companyId, lines: [{ productId, qty: 1, price: 12 }] }), 201).id;
  checked(await owner.post('/entities', { key: 'fls_equipment', name: 'FLS equipment' }), 201);
  checked(await owner.post('/entities/fls_equipment/fields', { key: 'tag', name: 'Tag', type: 'text', required: true }), 201);
  recordId = checked(await owner.post('/data/fls_equipment', { data: { name: 'Machine', tag: 'private-tag' } }), 201).id;
});

test('catalog includes system and custom fields, and rules are tenant-scoped and validated', async () => {
  const { items } = checked(await admin.get('/positions/field-catalog'));
  expect(items.find((entity: any) => entity.key === 'task').fields.map((field: any) => field.key)).toContain('field:task.description');
  expect(items.find((entity: any) => entity.key === 'custom:fls_equipment').fields.map((field: any) => field.key)).toContain('custom:fls_equipment.tag');
  expect((await member.get('/positions/field-catalog')).status).toBe(403);
  expect(checked(await other.post('/positions', { name: 'Foreign', fieldPermissions: [rule('custom:fls_equipment.tag', false, false)] }), 422).error.code)
    .toBe('invalid_field_permission');
  const [id] = await setRights([rule('field:task.description', false, false)]);
  expect((await other.patch(`/positions/${id}`, { fieldPermissions: [] })).status).toBe(404);
  expect((await member.patch(`/positions/${id}`, { fieldPermissions: [] })).status).toBe(403);
  expect((await other.get('/positions')).body.items).toEqual([]);
});

test('arbitrary CRUD fields are hidden on reads and can still be independently writable', async () => {
  await setRights([rule('field:task.description', false, true), rule('field:task.title', true, false)]);
  const access = checked(await member.get('/positions/me'));
  expect(access.hiddenFields).toContain('field:task.description');
  expect(access.readOnlyFields).toContain('field:task.title');
  expect(checked(await member.get(`/tasks/${taskId}`))).toMatchObject({ title: 'Public title' });
  expect(checked(await member.get(`/tasks/${taskId}`))).not.toHaveProperty('description');
  expect(checked(await member.get('/tasks')).items.find((task: any) => task.id === taskId)).not.toHaveProperty('description');
  expect(checked(await member.get('/tasks?q=private%20task%20note')).items).toHaveLength(0);
  expect(checked(await member.patch(`/tasks/${taskId}`, { title: 'Rejected' }), 403).error.code).toBe('field_forbidden');
  expect(checked(await member.patch(`/tasks/${taskId}`, { description: 'Blind edit' }))).not.toHaveProperty('description');
  expect(checked(await admin.get(`/tasks/${taskId}`)).description).toBe('Blind edit');
  expect(JSON.stringify(checked(await member.get('/events')))).not.toContain('Blind edit');
  await setRights([rule('field:task.description', false, true)], [rule('field:task.description', true, false)]);
  expect(checked(await member.patch(`/tasks/${taskId}`, { description: 'Visible edit' })).description).toBe('Visible edit');
});

test('custom fields share the same read and write rules, including search and filters', async () => {
  await setRights([rule('custom:fls_equipment.tag', false, true)]);
  const updated = checked(await member.patch(`/data/fls_equipment/${recordId}`, { data: { tag: 'invisible-tag' } }));
  expect(updated.data).toEqual({ name: 'Machine' });
  expect(checked(await member.get('/data/fls_equipment?q=invisible-tag')).items).toEqual([]);
  expect(checked(await member.get('/data-search?q=invisible-tag')).items).toEqual([]);
  expect((await member.get('/data/fls_equipment?filter=tag:eq:invisible-tag')).status).toBe(400);
  await setRights([rule('custom:fls_equipment.tag', true, false)]);
  expect(checked(await member.get(`/data/fls_equipment/${recordId}`)).data.tag).toBe('invisible-tag');
  expect(checked(await member.patch(`/data/fls_equipment/${recordId}`, { data: { tag: null } }), 403).error.code).toBe('field_forbidden');
  expect(checked(await member.patch(`/data/fls_equipment/${recordId}`, { data: { name: 'Updated' } })).data.tag).toBe('invisible-tag');
});

test('REST v1 applies the same masking and prevents inference through sorting and search', async () => {
  await setRights([rule('field:company.city', false, true)]);
  const { token } = checked(await member.post('/api-tokens', { name: 'FLS' }), 201);
  const bearer = (path: string) => new Client().req('GET', path, { headers: { authorization: `Bearer ${token}` }, ws: owner.workspaceId });
  expect(checked(await member.get('/companies?q=PrivateCity')).items).toEqual([]);
  expect(checked(await member.get('/companies?sort=city'), 403).error.code).toBe('field_forbidden');
  expect(checked(await bearer(`/v1/companies/${companyId}`))).not.toHaveProperty('city');
  expect(checked(await bearer('/v1/companies?q=PrivateCity')).items).toEqual([]);
});

test('document line restrictions cover detail, journal totals, print and replacement', async () => {
  await setRights([rule('field:document_line.price', false, false)]);
  const document = checked(await member.get(`/documents/${documentId}`));
  expect(document.lines[0]).not.toHaveProperty('price');
  expect(document).not.toHaveProperty('total');
  expect(checked(await member.get('/documents')).sum).not.toHaveProperty('total');
  expect(checked(await member.post(`/documents/${documentId}/pdf`, { form: 'quote' }), 403).error.code).toBe('field_forbidden');
  expect(checked(await member.patch(`/documents/${documentId}`, { lines: [] }), 403).error.code).toBe('field_forbidden');
  expect(checked(await member.patch(`/documents/${documentId}`, { comment: 'Public note' })).comment).toBe('Public note');
});
