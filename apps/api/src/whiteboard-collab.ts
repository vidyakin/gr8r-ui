/* Совместная работа над интерактивными досками (Yjs + WebSocket):
 * комнаты по (workspaceId, boardId), проверка доступа под RLS, presence/курсоры и дебаунс-сохранение в Postgres. */
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { isUuid, whiteboards, withContext, type Sql } from '@erp/db';
import type { Role } from '@erp/shared';

export interface CollabSocket {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

export interface CollabIdentity {
  userId: string;
  userName?: string;
  role?: Role;
}

export interface CollabCursor {
  x: number;
  y: number;
}

export interface CollabPeer {
  clientId: string;
  userId: string;
  name: string;
  color: string;
  cursor: CollabCursor | null;
  selectedIds: string[];
}

interface PeerState extends CollabPeer {
  socket: CollabSocket;
  role: Role;
}

interface BoardRoom {
  workspaceId: string;
  boardId: string;
  doc: Y.Doc;
  peers: Map<CollabSocket, PeerState>;
  dirty: boolean;
  lastWriterUserId: string;
  saveTimer: ReturnType<typeof setTimeout> | null;
  maxWaitTimer: ReturnType<typeof setTimeout> | null;
  flushingPromise: Promise<void> | null;
}

export interface WhiteboardCollabOptions {
  debounceMs?: number;
  maxWaitMs?: number;
  isSocketActive?: (workspaceId: string, socket: CollabSocket) => boolean;
}

const PEER_COLORS = [
  '#4B5BD6',
  '#E11D48',
  '#059669',
  '#D97706',
  '#7C3AED',
  '#0284C7',
  '#DB2777',
  '#0D9488',
] as const;

const DEFAULT_DEBOUNCE_MS = 800;
const DEFAULT_MAX_WAIT_MS = 5000;

const roomKey = (workspaceId: string, boardId: string) => `${workspaceId}\u0000${boardId}`;

function pickPeerColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length]!;
}

function safeSend(socket: CollabSocket, payload: Record<string, unknown>) {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    /* закрытый сокет уберётся через leaveSocket */
  }
}

function serializePeer(peer: PeerState): CollabPeer {
  return {
    clientId: peer.clientId,
    userId: peer.userId,
    name: peer.name,
    color: peer.color,
    cursor: peer.cursor,
    selectedIds: peer.selectedIds,
  };
}

function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function decodeBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function extractBoardSnapshot(doc: Y.Doc): { title: string; elements: Record<string, unknown>[] } {
  const meta = doc.getMap<unknown>('meta');
  const rawTitle = meta.get('title');
  const title = typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.slice(0, 200) : 'Новая доска';
  const elsMap = doc.getMap<unknown>('elements');
  const elements: Record<string, unknown>[] = [];
  for (const [, val] of elsMap) {
    const obj = val instanceof Y.Map ? (val.toJSON() as Record<string, unknown>) : (val as Record<string, unknown>);
    if (obj && typeof obj === 'object' && typeof obj.id === 'string' && typeof obj.type === 'string') {
      elements.push(obj);
    }
  }
  return { title, elements };
}

function populateDocFromRow(doc: Y.Doc, row: { title: string; elements: unknown[] }) {
  doc.transact(() => {
    const meta = doc.getMap<unknown>('meta');
    meta.set('title', row.title);
    const elsMap = doc.getMap<Y.Map<unknown>>('elements');
    if (Array.isArray(row.elements)) {
      for (const raw of row.elements) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = raw as Record<string, unknown>;
        if (typeof rec.id !== 'string') continue;
        const elMap = new Y.Map<unknown>();
        for (const [k, v] of Object.entries(rec)) {
          if (v !== undefined) elMap.set(k, v);
        }
        elsMap.set(rec.id, elMap);
      }
    }
  }, 'init');
}

export class WhiteboardCollabManager {
  private rooms = new Map<string, BoardRoom>();
  private loading = new Map<string, Promise<BoardRoom | null>>();
  private socketRooms = new WeakMap<CollabSocket, Set<string>>();
  private debounceMs: number;
  private maxWaitMs: number;
  private isSocketActive?: (workspaceId: string, socket: CollabSocket) => boolean;

  constructor(
    private sql: Sql,
    opts: WhiteboardCollabOptions = {},
  ) {
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxWaitMs = opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.isSocketActive = opts.isSocketActive;
  }

  /** Подключает сокет к комнате доски (или создаёт комнату, загружая её под RLS) */
  async handleJoin(workspaceId: string, socket: CollabSocket, identity: CollabIdentity, msg: Record<string, unknown>) {
    const boardId = typeof msg.boardId === 'string' ? msg.boardId.trim() : '';
    if (!isUuid(boardId)) {
      safeSend(socket, { type: 'wb.error', boardId, code: 'invalid_board_id', message: 'Board id must be a UUID' });
      return;
    }

    const key = roomKey(workspaceId, boardId);
    const room = await this.getOrLoadRoom(workspaceId, boardId, identity.userId);
    if (!room) {
      safeSend(socket, { type: 'wb.error', boardId, code: 'not_found', message: 'Whiteboard not found' });
      return;
    }

    // Сокет мог закрыться, пока мы ждали ответ БД
    if (this.isSocketActive && !this.isSocketActive(workspaceId, socket)) {
      if (room.peers.size === 0 && !room.dirty && !room.flushingPromise) {
        this.rooms.delete(key);
      }
      return;
    }

    const existing = room.peers.get(socket);
    let peer: PeerState;
    if (existing) {
      peer = existing;
    } else {
      const requestedId = typeof msg.clientId === 'string' && msg.clientId.trim().length > 0 ? msg.clientId.trim().slice(0, 64) : '';
      const usedIds = new Set(Array.from(room.peers.values()).map(p => p.clientId));
      const clientId = requestedId && !usedIds.has(requestedId) ? requestedId : crypto.randomUUID();
      peer = {
        socket,
        clientId,
        userId: identity.userId,
        name: identity.userName?.trim() || 'Участник',
        color: pickPeerColor(identity.userId),
        role: identity.role ?? 'member',
        cursor: null,
        selectedIds: [],
      };
      room.peers.set(socket, peer);
      let keys = this.socketRooms.get(socket);
      if (!keys) this.socketRooms.set(socket, (keys = new Set()));
      keys.add(key);
    }

    const otherPeers: CollabPeer[] = [];
    for (const [s, p] of room.peers) {
      if (s !== socket) otherPeers.push(serializePeer(p));
    }

    safeSend(socket, {
      type: 'wb.init',
      boardId,
      clientId: peer.clientId,
      role: peer.role,
      update: encodeBase64(Y.encodeStateAsUpdate(room.doc)),
      peers: otherPeers,
    });

    if (!existing) {
      this.broadcastToRoom(room, socket, {
        type: 'wb.awareness',
        boardId,
        ...serializePeer(peer),
      });
    }
  }

  /** Применяет бинарное Yjs-обновление от участника (кроме guest) и планирует сохранение в БД */
  handleUpdate(workspaceId: string, socket: CollabSocket, identity: CollabIdentity, msg: Record<string, unknown>) {
    const boardId = typeof msg.boardId === 'string' ? msg.boardId.trim() : '';
    if (identity.role === 'guest') {
      safeSend(socket, { type: 'wb.error', boardId, code: 'forbidden', message: 'Guests cannot edit whiteboards' });
      return;
    }
    if (!isUuid(boardId) || typeof msg.update !== 'string' || msg.update.length === 0) {
      safeSend(socket, { type: 'wb.error', boardId, code: 'invalid_update', message: 'Invalid whiteboard update payload' });
      return;
    }

    const room = this.rooms.get(roomKey(workspaceId, boardId));
    const peer = room?.peers.get(socket);
    if (!room || !peer) {
      safeSend(socket, { type: 'wb.error', boardId, code: 'not_joined', message: 'Join the whiteboard before sending updates' });
      return;
    }
    if (peer.role === 'guest') {
      safeSend(socket, { type: 'wb.error', boardId, code: 'forbidden', message: 'Guests cannot edit whiteboards' });
      return;
    }

    try {
      const bin = decodeBase64(msg.update);
      if (bin.byteLength === 0) throw new Error('empty update');
      Y.applyUpdate(room.doc, bin, socket);
    } catch {
      safeSend(socket, { type: 'wb.error', boardId, code: 'invalid_update', message: 'Malformed Yjs update' });
      return;
    }

    room.dirty = true;
    room.lastWriterUserId = identity.userId;
    this.scheduleFlush(room);

    this.broadcastToRoom(room, socket, {
      type: 'wb.update',
      boardId,
      update: msg.update,
      fromClientId: peer.clientId,
    });
  }

  /** Обновляет курсор и выделение участника и рассылает другим в комнате */
  handleAwareness(workspaceId: string, socket: CollabSocket, msg: Record<string, unknown>) {
    const boardId = typeof msg.boardId === 'string' ? msg.boardId.trim() : '';
    if (!isUuid(boardId)) return;
    const room = this.rooms.get(roomKey(workspaceId, boardId));
    const peer = room?.peers.get(socket);
    if (!room || !peer) return;

    if ('cursor' in msg) {
      if (msg.cursor === null) {
        peer.cursor = null;
      } else if (
        msg.cursor &&
        typeof msg.cursor === 'object' &&
        Number.isFinite((msg.cursor as CollabCursor).x) &&
        Number.isFinite((msg.cursor as CollabCursor).y)
      ) {
        peer.cursor = {
          x: (msg.cursor as CollabCursor).x,
          y: (msg.cursor as CollabCursor).y,
        };
      }
    }

    if (Array.isArray(msg.selectedIds)) {
      peer.selectedIds = msg.selectedIds.filter((id): id is string => typeof id === 'string').slice(0, 500);
    }

    this.broadcastToRoom(room, socket, {
      type: 'wb.awareness',
      boardId,
      ...serializePeer(peer),
    });
  }

  /** Явный выход сокета из комнаты конкретной доски */
  async handleLeave(workspaceId: string, socket: CollabSocket, msg: Record<string, unknown>) {
    const boardId = typeof msg.boardId === 'string' ? msg.boardId.trim() : '';
    if (!isUuid(boardId)) return;
    const key = roomKey(workspaceId, boardId);
    this.socketRooms.get(socket)?.delete(key);
    await this.detachFromRoom(key, socket);
  }

  /** Удаляет сокет из всех комнат досок при закрытии соединения */
  async leaveSocket(socket: CollabSocket) {
    const keys = this.socketRooms.get(socket);
    if (!keys || keys.size === 0) return;
    const list = Array.from(keys);
    keys.clear();
    await Promise.all(list.map(key => this.detachFromRoom(key, socket)));
  }

  /** Принудительно сбрасывает все несохранённые снапшоты в Postgres */
  async flushAll() {
    if (this.loading.size > 0) {
      await Promise.allSettled(this.loading.values());
    }
    for (const room of this.rooms.values()) {
      this.clearTimers(room);
    }
    await Promise.allSettled(Array.from(this.rooms.values(), r => this.flushRoom(r)));
  }

  /** Завершение работы менеджера (вызывается из Hub.stop()) */
  async stop() {
    await this.flushAll();
    for (const room of this.rooms.values()) {
      this.clearTimers(room);
      room.doc.destroy();
    }
    this.rooms.clear();
  }

  /** Количество активных комнат (для тестов и диагностики) */
  get roomCount() {
    return this.rooms.size;
  }

  private async getOrLoadRoom(workspaceId: string, boardId: string, userId: string): Promise<BoardRoom | null> {
    const key = roomKey(workspaceId, boardId);
    const existing = this.rooms.get(key);
    if (existing) return existing;

    const inflight = this.loading.get(key);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const [row] = await withContext(this.sql, { userId, workspaceId }, db =>
          db
            .select({ id: whiteboards.id, title: whiteboards.title, elements: whiteboards.elements })
            .from(whiteboards)
            .where(eq(whiteboards.id, boardId))
            .limit(1),
        );
        if (!row) return null;

        // Повторная проверка на случай параллельной инициализации
        const already = this.rooms.get(key);
        if (already) return already;

        const doc = new Y.Doc();
        populateDocFromRow(doc, {
          title: row.title,
          elements: Array.isArray(row.elements) ? row.elements : [],
        });

        const room: BoardRoom = {
          workspaceId,
          boardId,
          doc,
          peers: new Map(),
          dirty: false,
          lastWriterUserId: userId,
          saveTimer: null,
          maxWaitTimer: null,
          flushingPromise: null,
        };
        this.rooms.set(key, room);
        return room;
      } finally {
        this.loading.delete(key);
      }
    })();

    this.loading.set(key, promise);
    return promise;
  }

  private broadcastToRoom(room: BoardRoom, exclude: CollabSocket, payload: Record<string, unknown>) {
    const encoded = JSON.stringify(payload);
    for (const socket of room.peers.keys()) {
      if (socket === exclude) continue;
      try {
        socket.send(encoded);
      } catch {
        /* закрытый сокет уберёт onClose */
      }
    }
  }

  private clearTimers(room: BoardRoom) {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    if (room.maxWaitTimer) {
      clearTimeout(room.maxWaitTimer);
      room.maxWaitTimer = null;
    }
  }

  private scheduleFlush(room: BoardRoom) {
    if (room.saveTimer) clearTimeout(room.saveTimer);
    room.saveTimer = setTimeout(() => {
      this.clearTimers(room);
      void this.flushRoom(room);
    }, this.debounceMs);

    if (!room.maxWaitTimer) {
      room.maxWaitTimer = setTimeout(() => {
        this.clearTimers(room);
        void this.flushRoom(room);
      }, this.maxWaitMs);
    }
  }

  private async detachFromRoom(key: string, socket: CollabSocket) {
    const room = this.rooms.get(key);
    if (!room) return;
    const peer = room.peers.get(socket);
    if (!peer) return;

    room.peers.delete(socket);
    this.broadcastToRoom(room, socket, {
      type: 'wb.awareness_leave',
      boardId: room.boardId,
      clientId: peer.clientId,
    });

    if (room.peers.size === 0) {
      this.clearTimers(room);
      if (room.dirty || room.flushingPromise) {
        await this.flushRoom(room);
      }
      if (room.peers.size === 0 && !room.dirty && !room.flushingPromise && !this.loading.has(key)) {
        room.doc.destroy();
        this.rooms.delete(key);
      }
    }
  }

  private flushRoom(room: BoardRoom): Promise<void> {
    if (room.flushingPromise) return room.flushingPromise;

    const promise = (async () => {
      try {
        while (room.dirty) {
          room.dirty = false;
          const { title, elements } = extractBoardSnapshot(room.doc);
          const userId = room.lastWriterUserId;
          await withContext(this.sql, { userId, workspaceId: room.workspaceId }, async db => {
            await db
              .update(whiteboards)
              .set({ title, elements, updatedAt: new Date() })
              .where(eq(whiteboards.id, room.boardId));
          });
        }
      } catch (err) {
        console.error('[whiteboard-collab] failed to flush board snapshot', room.boardId, err);
      } finally {
        room.flushingPromise = null;
      }
    })();

    room.flushingPromise = promise;
    return promise;
  }
}
