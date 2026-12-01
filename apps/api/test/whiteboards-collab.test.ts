/* Совместная работа над досками (Yjs + WebSocket): слияние, права guest, изоляция RLS, снапшот в БД и presence. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { websocket } from '../src/app';
import { Client, addMember, app, hub } from './helpers';

let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(async () => {
  await hub.start();
  server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  base = `ws://localhost:${server.port}`;
});

afterAll(async () => {
  server.stop(true);
  await hub.stop();
});

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromBase64 = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

function connectWs(url: string, cookie: string) {
  const messages: Record<string, any>[] = [];
  const ws = new WebSocket(url, { headers: { cookie } } as never);
  const waiters: (() => void)[] = [];
  ws.onmessage = e => {
    messages.push(JSON.parse(String(e.data)));
    waiters.splice(0).forEach(w => w());
  };
  const opened = new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error('ws error'));
    ws.onclose = e => rej(new Error(`closed ${e.code}`));
  });
  const until = async <T = Record<string, any>>(pred: (m: Record<string, any>[]) => T | false | null | undefined, ms = 3000): Promise<T> => {
    const t0 = Date.now();
    while (true) {
      const hit = pred(messages);
      if (hit) return hit;
      if (Date.now() - t0 > ms) throw new Error(`timeout; got ${JSON.stringify(messages)}`);
      await new Promise<void>(r => {
        waiters.push(r);
        setTimeout(r, 30);
      });
    }
  };
  const send = (payload: Record<string, unknown>) => ws.send(JSON.stringify(payload));
  return { ws, messages, opened, until, send };
}

function addElementToDoc(doc: Y.Doc, el: Record<string, unknown>, origin = 'local') {
  doc.transact(() => {
    const elsMap = doc.getMap<Y.Map<unknown>>('elements');
    const elMap = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(el)) elMap.set(k, v);
    elsMap.set(String(el.id), elMap);
  }, origin);
}

describe('whiteboards Yjs collaboration', () => {
  test('merges concurrent Y.Doc edits from two clients without losing elements or fields', async () => {
    const owner = new Client();
    await owner.signup({ name: 'Alice Owner' });
    const member = await addMember(owner, 'member');

    const created = await owner.post('/whiteboards', {
      title: 'Initial Board',
      elements: [
        { id: 'shared-1', type: 'sticky', x: 10, y: 20, w: 180, h: 120, text: 'Base', color: '#FEF08A', zIndex: 1 },
      ],
    });
    expect(created.status).toBe(201);
    const boardId = created.body.id as string;

    const s1 = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, owner.cookie);
    const s2 = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, member.cookie);
    await Promise.all([s1.opened, s2.opened]);

    s1.send({ type: 'wb.join', boardId, clientId: 'c-owner' });
    s2.send({ type: 'wb.join', boardId, clientId: 'c-member' });

    const init1 = await s1.until(m => m.find(x => x.type === 'wb.init' && x.boardId === boardId));
    const init2 = await s2.until(m => m.find(x => x.type === 'wb.init' && x.boardId === boardId));

    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    Y.applyUpdate(doc1, fromBase64(init1.update), 'remote');
    Y.applyUpdate(doc2, fromBase64(init2.update), 'remote');

    const updates1: string[] = [];
    const updates2: string[] = [];
    doc1.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'local') updates1.push(toBase64(u));
    });
    doc2.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'local') updates2.push(toBase64(u));
    });

    // Конкурентные правки на обоих клиентах: разные новые элементы + разные поля одного элемента
    addElementToDoc(doc1, { id: 'el-a', type: 'sticky', x: 50, y: 50, w: 160, h: 120, text: 'From A', color: '#BFDBFE', zIndex: 2 });
    doc1.transact(() => {
      doc1.getMap<Y.Map<unknown>>('elements').get('shared-1')!.set('x', 333);
    }, 'local');

    addElementToDoc(doc2, { id: 'el-b', type: 'sticky', x: 250, y: 80, w: 160, h: 120, text: 'From B', color: '#BBF7D0', zIndex: 3 });
    doc2.transact(() => {
      doc2.getMap<Y.Map<unknown>>('elements').get('shared-1')!.set('text', 'Updated by B');
    }, 'local');

    for (const u of updates1) s1.send({ type: 'wb.update', boardId, update: u });
    for (const u of updates2) s2.send({ type: 'wb.update', boardId, update: u });

    const uFor1 = await s1.until(m => {
      const list = m.filter(x => x.type === 'wb.update' && x.fromClientId === 'c-member');
      return list.length >= updates2.length ? list : null;
    });
    const uFor2 = await s2.until(m => {
      const list = m.filter(x => x.type === 'wb.update' && x.fromClientId === 'c-owner');
      return list.length >= updates1.length ? list : null;
    });

    for (const msg of uFor1) Y.applyUpdate(doc1, fromBase64(msg.update), 'remote');
    for (const msg of uFor2) Y.applyUpdate(doc2, fromBase64(msg.update), 'remote');

    const json1 = doc1.getMap<Y.Map<unknown>>('elements').toJSON() as Record<string, Record<string, unknown>>;
    const json2 = doc2.getMap<Y.Map<unknown>>('elements').toJSON() as Record<string, Record<string, unknown>>;

    expect(Object.keys(json1).sort()).toEqual(['el-a', 'el-b', 'shared-1']);
    expect(Object.keys(json2).sort()).toEqual(['el-a', 'el-b', 'shared-1']);
    expect(json1['shared-1']).toMatchObject({ x: 333, text: 'Updated by B' });
    expect(json2['shared-1']).toMatchObject({ x: 333, text: 'Updated by B' });

    s1.ws.close();
    s2.ws.close();
    doc1.destroy();
    doc2.destroy();
  });

  test('forbids wb.update for guest role while allowing read and awareness', async () => {
    const owner = new Client();
    await owner.signup({ name: 'Board Owner' });
    const guest = await addMember(owner, 'guest');

    const created = await owner.post('/whiteboards', { title: 'Guest Readonly' });
    const boardId = created.body.id as string;

    const sOwner = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, owner.cookie);
    const sGuest = connectWs(`${base}/ws?workspace=${guest.workspaceId}`, guest.cookie);
    await Promise.all([sOwner.opened, sGuest.opened]);

    sOwner.send({ type: 'wb.join', boardId, clientId: 'c-own' });
    sGuest.send({ type: 'wb.join', boardId, clientId: 'c-guest' });

    await sOwner.until(m => m.find(x => x.type === 'wb.init'));
    const guestInit = await sGuest.until(m => m.find(x => x.type === 'wb.init'));
    expect(guestInit.role).toBe('guest');

    // Presence (курсор/выделение) разрешён даже гостю
    sGuest.send({ type: 'wb.awareness', boardId, cursor: { x: 120, y: 240 }, selectedIds: [] });
    const aware = await sOwner.until(m => m.find(x => x.type === 'wb.awareness' && x.clientId === 'c-guest' && x.cursor !== null));
    expect(aware.cursor).toEqual({ x: 120, y: 240 });

    // Попытка гостя отправить wb.update отклоняется
    const docGuest = new Y.Doc();
    Y.applyUpdate(docGuest, fromBase64(guestInit.update), 'remote');
    let badUpdate = '';
    docGuest.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'local') badUpdate = toBase64(u);
    });
    addElementToDoc(docGuest, { id: 'hack', type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'Nope', color: '#fff', zIndex: 1 });

    sGuest.send({ type: 'wb.update', boardId, update: badUpdate });
    const errMsg = await sGuest.until(m => m.find(x => x.type === 'wb.error'));
    expect(errMsg.code).toBe('forbidden');

    await new Promise(r => setTimeout(r, 120));
    expect(sOwner.messages.filter(x => x.type === 'wb.update')).toHaveLength(0);

    sOwner.ws.close();
    sGuest.ws.close();
    docGuest.destroy();
  });

  test('enforces tenant isolation / RLS and boardId validation on wb.join', async () => {
    const a = new Client();
    await a.signup({ name: 'Tenant A' });
    const b = new Client();
    await b.signup({ name: 'Tenant B' });

    const created = await a.post('/whiteboards', { title: 'Secret A Board' });
    const boardA = created.body.id as string;

    const sb = connectWs(`${base}/ws?workspace=${b.workspaceId}`, b.cookie);
    await sb.opened;
    await sb.until(m => m.find(x => x.type === 'ready'));

    sb.send({ type: 'wb.join', boardId: boardA });
    const notFound = await sb.until(m => m.find(x => x.type === 'wb.error' && x.boardId === boardA));
    expect(notFound.code).toBe('not_found');

    sb.send({ type: 'wb.join', boardId: 'not-a-uuid' });
    const badId = await sb.until(m => m.find(x => x.type === 'wb.error' && x.code === 'invalid_board_id'));
    expect(badId.code).toBe('invalid_board_id');

    sb.ws.close();
  });

  test('persists Y.Doc snapshot to Postgres when the last participant leaves', async () => {
    const owner = new Client();
    await owner.signup({ name: 'Persist User' });
    const created = await owner.post('/whiteboards', { title: 'Before Collab' });
    const boardId = created.body.id as string;

    const s = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, owner.cookie);
    await s.opened;
    s.send({ type: 'wb.join', boardId, clientId: 'c-persist' });
    const init = await s.until(m => m.find(x => x.type === 'wb.init'));

    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromBase64(init.update), 'remote');
    const updates: string[] = [];
    doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'local') updates.push(toBase64(u));
    });

    doc.transact(() => {
      doc.getMap('meta').set('title', 'After Collab');
    }, 'local');
    addElementToDoc(doc, { id: 'el-saved', type: 'sticky', x: 30, y: 40, w: 190, h: 140, text: 'Saved note', color: '#FEF08A', zIndex: 1 });

    for (const u of updates) s.send({ type: 'wb.update', boardId, update: u });

    // Закрываем последнего участника -> немедленный flush в БД
    s.ws.close();
    const deadline = Date.now() + 3000;
    while ((hub.collab?.roomCount ?? 0) > 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    await hub.collab?.flushAll();

    const fetched = await owner.get(`/whiteboards/${boardId}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.title).toBe('After Collab');
    expect(fetched.body.elements).toHaveLength(1);
    expect(fetched.body.elements[0]).toMatchObject({ id: 'el-saved', text: 'Saved note' });

    doc.destroy();
  });

  test('broadcasts presence updates and cleans up peer on disconnect', async () => {
    const owner = new Client();
    await owner.signup({ name: 'Presence One' });
    const member = await addMember(owner, 'member');
    const created = await owner.post('/whiteboards', { title: 'Presence Board' });
    const boardId = created.body.id as string;

    const s1 = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, owner.cookie);
    const s2 = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, member.cookie);
    await Promise.all([s1.opened, s2.opened]);

    s1.send({ type: 'wb.join', boardId, clientId: 'p1' });
    await s1.until(m => m.find(x => x.type === 'wb.init'));

    s2.send({ type: 'wb.join', boardId, clientId: 'p2' });
    await s2.until(m => m.find(x => x.type === 'wb.init'));

    s2.send({ type: 'wb.awareness', boardId, cursor: { x: 15, y: 25 }, selectedIds: ['el-1'] });
    const aware = await s1.until(m => m.find(x => x.type === 'wb.awareness' && x.clientId === 'p2' && x.cursor?.x === 15));
    expect(aware.selectedIds).toEqual(['el-1']);
    expect(aware.color).toBeString();

    // Отключение p2 -> p1 получает wb.awareness_leave, а новый участник не видит p2 в wb.init.peers
    s2.ws.close();
    const leaveMsg = await s1.until(m => m.find(x => x.type === 'wb.awareness_leave' && x.clientId === 'p2'));
    expect(leaveMsg.boardId).toBe(boardId);

    const s3 = connectWs(`${base}/ws?workspace=${owner.workspaceId}`, member.cookie);
    await s3.opened;
    s3.send({ type: 'wb.join', boardId, clientId: 'p3' });
    const init3 = await s3.until(m => m.find(x => x.type === 'wb.init'));
    expect(init3.peers.map((p: any) => p.clientId)).toEqual(['p1']);

    s1.ws.close();
    s3.ws.close();
  });
});
