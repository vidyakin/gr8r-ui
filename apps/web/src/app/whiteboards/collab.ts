/* Совместная работа на доске (фронтенд): Y.Doc + WebSocket /api/ws, presence и живые курсоры */
import * as React from 'react';
import * as Y from 'yjs';
import type { WbElement, WbRemotePeer } from './canvas/types';
import { fromApiElement, toApiElement } from './data';

export type CollabStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface UseWhiteboardCollabOptions {
  workspaceId: string;
  boardId: string;
  readOnly?: boolean;
  onRemoteState: (state: { title?: string; elements: WbElement[] }) => void;
}

export interface WhiteboardCollabHandle {
  status: CollabStatus;
  synced: boolean;
  peers: WbRemotePeer[];
  setTitle: (title: string) => void;
  setElements: (elements: WbElement[]) => void;
  sendCursor: (cursor: { x: number; y: number } | null) => void;
  sendSelection: (selectedIds: string[]) => void;
}

const AWARENESS_THROTTLE_MS = 50;

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  return false;
}

function docToState(doc: Y.Doc): { title?: string; elements: WbElement[] } {
  const rawTitle = doc.getMap<unknown>('meta').get('title');
  const title = typeof rawTitle === 'string' ? rawTitle : undefined;
  const elsMap = doc.getMap<unknown>('elements');
  const elements: WbElement[] = [];
  for (const [, val] of elsMap) {
    const raw = val instanceof Y.Map ? (val.toJSON() as Record<string, unknown>) : (val as Record<string, unknown>);
    if (raw && typeof raw === 'object' && typeof raw.id === 'string' && typeof raw.type === 'string') {
      elements.push(fromApiElement(raw));
    }
  }
  elements.sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  return { title, elements };
}

function syncElementsToDoc(doc: Y.Doc, nextElements: WbElement[]) {
  const elsMap = doc.getMap<Y.Map<unknown>>('elements');
  const nextIds = new Set<string>();

  doc.transact(() => {
    for (const wbEl of nextElements) {
      nextIds.add(wbEl.id);
      const apiEl = toApiElement(wbEl) as unknown as Record<string, unknown>;
      let elMap = elsMap.get(wbEl.id);
      if (!elMap) {
        elMap = new Y.Map<unknown>();
        for (const [k, v] of Object.entries(apiEl)) {
          if (v !== undefined) elMap.set(k, v);
        }
        elsMap.set(wbEl.id, elMap);
      } else {
        for (const existingKey of Array.from(elMap.keys())) {
          if (!(existingKey in apiEl) || apiEl[existingKey] === undefined) {
            elMap.delete(existingKey);
          }
        }
        for (const [k, v] of Object.entries(apiEl)) {
          if (v === undefined) continue;
          if (!deepEqual(elMap.get(k), v)) {
            elMap.set(k, v);
          }
        }
      }
    }

    for (const existingId of Array.from(elsMap.keys())) {
      if (!nextIds.has(existingId)) {
        elsMap.delete(existingId);
      }
    }
  }, 'local');
}

export function useWhiteboardCollab({
  workspaceId,
  boardId,
  readOnly = false,
  onRemoteState,
}: UseWhiteboardCollabOptions): WhiteboardCollabHandle {
  const [status, setStatus] = React.useState<CollabStatus>('connecting');
  const [synced, setSynced] = React.useState(false);
  const [peers, setPeers] = React.useState<WbRemotePeer[]>([]);

  const onRemoteStateRef = React.useRef(onRemoteState);
  onRemoteStateRef.current = onRemoteState;
  const readOnlyRef = React.useRef(readOnly);
  readOnlyRef.current = readOnly;

  // Активный Y.Doc живёт на пару (workspaceId, boardId) и не сбрасывается при фоновой инвалидации кэша
  const doc = React.useMemo(() => new Y.Doc(), [workspaceId, boardId]);
  const sockRef = React.useRef<WebSocket | null>(null);
  const joinedRef = React.useRef(false);
  const hasPendingLocalRef = React.useRef(false);
  const myClientIdRef = React.useRef<string>('');
  const peersRef = React.useRef(new Map<string, WbRemotePeer>());

  const awarenessStateRef = React.useRef<{ cursor: { x: number; y: number } | null; selectedIds: string[] }>({
    cursor: null,
    selectedIds: [],
  });
  const awarenessTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAwarenessAtRef = React.useRef(0);

  const flushAwareness = React.useCallback(() => {
    awarenessTimerRef.current = null;
    const sock = sockRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN || !joinedRef.current) return;
    lastAwarenessAtRef.current = Date.now();
    sock.send(
      JSON.stringify({
        type: 'wb.awareness',
        boardId,
        cursor: awarenessStateRef.current.cursor,
        selectedIds: awarenessStateRef.current.selectedIds,
      }),
    );
  }, [boardId]);

  const scheduleAwareness = React.useCallback(() => {
    const elapsed = Date.now() - lastAwarenessAtRef.current;
    if (elapsed >= AWARENESS_THROTTLE_MS && !awarenessTimerRef.current) {
      flushAwareness();
      return;
    }
    if (!awarenessTimerRef.current) {
      awarenessTimerRef.current = setTimeout(flushAwareness, Math.max(0, AWARENESS_THROTTLE_MS - elapsed));
    }
  }, [flushAwareness]);

  React.useEffect(() => {
    let disposed = false;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    const clientId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    myClientIdRef.current = clientId;
    joinedRef.current = false;
    hasPendingLocalRef.current = false;
    peersRef.current.clear();
    setPeers([]);
    setSynced(false);
    setStatus('connecting');

    const onDocUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') {
        const sock = sockRef.current;
        if (sock && sock.readyState === WebSocket.OPEN && joinedRef.current && !readOnlyRef.current) {
          sock.send(JSON.stringify({ type: 'wb.update', boardId, update: toBase64(update) }));
        } else {
          hasPendingLocalRef.current = true;
        }
        return;
      }
      if (origin === 'remote') {
        onRemoteStateRef.current(docToState(doc));
      }
    };
    doc.on('update', onDocUpdate);

    const connect = () => {
      if (disposed) return;
      if (typeof WebSocket === 'undefined') {
        setStatus('offline');
        return;
      }
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/api/ws?workspace=${workspaceId}`);
      sockRef.current = sock;

      const sendJoin = () => {
        if (sock.readyState === WebSocket.OPEN) {
          sock.send(JSON.stringify({ type: 'wb.join', boardId, clientId: myClientIdRef.current }));
        }
      };

      sock.onopen = () => {
        retry = 0;
        pingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) sock.send('ping');
        }, 25_000);
        sendJoin();
      };

      sock.onmessage = evt => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'wb.init' && msg.boardId === boardId) {
          if (typeof msg.clientId === 'string') myClientIdRef.current = msg.clientId;
          if (typeof msg.update === 'string' && msg.update.length > 0) {
            try {
              Y.applyUpdate(doc, fromBase64(msg.update), 'remote');
            } catch {
              /* повреждённый снапшот игнорируем */
            }
          }
          joinedRef.current = true;
          setSynced(true);
          setStatus('connected');

          const nextPeers = new Map<string, WbRemotePeer>();
          if (Array.isArray(msg.peers)) {
            for (const p of msg.peers as WbRemotePeer[]) {
              if (p && typeof p.clientId === 'string' && p.clientId !== myClientIdRef.current) {
                nextPeers.set(p.clientId, p);
              }
            }
          }
          peersRef.current = nextPeers;
          setPeers(Array.from(nextPeers.values()));

          // Если до подключения или во время обрыва накопились локальные правки — досылаем состояние
          if (hasPendingLocalRef.current && !readOnlyRef.current && sock.readyState === WebSocket.OPEN) {
            hasPendingLocalRef.current = false;
            sock.send(JSON.stringify({ type: 'wb.update', boardId, update: toBase64(Y.encodeStateAsUpdate(doc)) }));
          }
          if (awarenessStateRef.current.cursor || awarenessStateRef.current.selectedIds.length > 0) {
            flushAwareness();
          }
          return;
        }

        if (msg.type === 'wb.update' && msg.boardId === boardId && typeof msg.update === 'string') {
          if (msg.fromClientId && msg.fromClientId === myClientIdRef.current) return;
          try {
            Y.applyUpdate(doc, fromBase64(msg.update), 'remote');
          } catch {
            /* игнорируем некорректный апдейт */
          }
          return;
        }

        if (msg.type === 'wb.awareness' && msg.boardId === boardId && typeof msg.clientId === 'string') {
          if (msg.clientId === myClientIdRef.current) return;
          const peer: WbRemotePeer = {
            clientId: msg.clientId,
            userId: String(msg.userId ?? ''),
            name: String(msg.name ?? ''),
            color: String(msg.color ?? '#4B5BD6'),
            cursor: msg.cursor && typeof msg.cursor === 'object' ? (msg.cursor as { x: number; y: number }) : null,
            selectedIds: Array.isArray(msg.selectedIds) ? (msg.selectedIds as string[]) : [],
          };
          peersRef.current.set(peer.clientId, peer);
          setPeers(Array.from(peersRef.current.values()));
          return;
        }

        if (msg.type === 'wb.awareness_leave' && msg.boardId === boardId && typeof msg.clientId === 'string') {
          if (peersRef.current.delete(msg.clientId)) {
            setPeers(Array.from(peersRef.current.values()));
          }
        }
      };

      sock.onclose = () => {
        clearInterval(pingTimer);
        if (sockRef.current === sock) sockRef.current = null;
        joinedRef.current = false;
        peersRef.current.clear();
        setPeers([]);
        if (disposed) return;
        setStatus(retry === 0 ? 'reconnecting' : 'offline');
        retryTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 15_000));
      };
    };

    connect();

    return () => {
      disposed = true;
      doc.off('update', onDocUpdate);
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      if (awarenessTimerRef.current) {
        clearTimeout(awarenessTimerRef.current);
        awarenessTimerRef.current = null;
      }
      const sock = sockRef.current;
      sockRef.current = null;
      if (sock) {
        if (sock.readyState === WebSocket.OPEN && joinedRef.current) {
          try {
            sock.send(JSON.stringify({ type: 'wb.leave', boardId }));
          } catch {
            /* ignore */
          }
        }
        sock.close();
      }
      joinedRef.current = false;
      doc.destroy();
    };
  }, [workspaceId, boardId, doc, flushAwareness]);

  const setTitle = React.useCallback(
    (title: string) => {
      if (readOnlyRef.current) return;
      doc.transact(() => {
        const meta = doc.getMap<unknown>('meta');
        if (meta.get('title') !== title) meta.set('title', title);
      }, 'local');
    },
    [doc],
  );

  const setElements = React.useCallback(
    (elements: WbElement[]) => {
      if (readOnlyRef.current) return;
      syncElementsToDoc(doc, elements);
    },
    [doc],
  );

  const sendCursor = React.useCallback(
    (cursor: { x: number; y: number } | null) => {
      awarenessStateRef.current.cursor = cursor;
      scheduleAwareness();
    },
    [scheduleAwareness],
  );

  const sendSelection = React.useCallback(
    (selectedIds: string[]) => {
      awarenessStateRef.current.selectedIds = selectedIds;
      scheduleAwareness();
    },
    [scheduleAwareness],
  );

  return {
    status,
    synced,
    peers,
    setTitle,
    setElements,
    sendCursor,
    sendSelection,
  };
}
