/* Плавающий виджет ИИ-консультанта: SSE-стриминг + JSON fallback, XSS-безопасный рендер */
import * as React from 'react';
import { ArrowRight, ArrowUpRight, Maximize2, MessageSquare, Minimize2, SendHorizontal, Sparkles, X } from 'lucide-react';
import { DEFAULT_LOCALE, type Locale } from '../i18n';
import { getChatStrings } from '../i18n/chat';
import { getVisitorName } from './visitor-id';
import './chat-widget.css';

interface ChatMsg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  truncated?: boolean;
}

const MAX_API_MESSAGES_BYTES = 14_000;
const SESSION_STORAGE_KEY = 'futureerp.chat.session.v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Генератор UUID v4 с fallback для WebView / браузеров без crypto.randomUUID */
function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function loadStoredSession(): { sessionId: string; messages: ChatMsg[] } {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as { sessionId?: unknown; messages?: unknown };
      const sid = typeof parsed.sessionId === 'string' && UUID_RE.test(parsed.sessionId) ? parsed.sessionId : generateUuid();
      const msgs: ChatMsg[] = Array.isArray(parsed.messages)
        ? parsed.messages
            .filter(
              (m): m is ChatMsg =>
                Boolean(m) &&
                typeof m === 'object' &&
                ((m as ChatMsg).role === 'user' || (m as ChatMsg).role === 'assistant') &&
                typeof (m as ChatMsg).content === 'string' &&
                (m as ChatMsg).content.length > 0,
            )
            .slice(-30)
            .map((m, i) => ({ id: i + 1, role: m.role, content: m.content, truncated: Boolean(m.truncated) }))
        : [];
      return { sessionId: sid, messages: msgs };
    }
  } catch {
    /* приватный режим или повреждённый JSON */
  }
  return { sessionId: generateUuid(), messages: [] };
}

function saveStoredSession(sessionId: string, messages: ChatMsg[]): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const clean = messages.filter(m => m.content.length > 0).slice(-30);
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ sessionId, messages: clean }));
  } catch {
    /* игнорируем квоту или приватный режим */
  }
}

function buildApiMessages(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const prepared = history
    .slice(-10)
    .map(({ role, content }) => ({
      role,
      content: role === 'user' ? content.slice(0, 800) : content.length > 3500 ? content.slice(-3500) : content,
    }));
  const enc = new TextEncoder();
  while (prepared.length > 1 && enc.encode(JSON.stringify(prepared)).length > MAX_API_MESSAGES_BYTES) {
    prepared.shift();
  }
  return prepared;
}

const ALLOWED_ORIGIN = 'https://future-erp.ru/';
const APP_URL = (import.meta.env.VITE_APP_URL as string | undefined)?.trim() || '/app/';

function resolveChatUrl(): string {
  const direct = (import.meta.env.VITE_CHAT_URL as string | undefined)?.trim();
  if (direct) return direct;
  const leadUrl = (import.meta.env.VITE_LEAD_FORM_URL as string | undefined)?.trim();
  if (leadUrl) {
    try {
      if (/\/hooks\/leads\/[^/]+/i.test(leadUrl)) return leadUrl.replace(/\/hooks\/leads\/.*$/i, '/hooks/chat');
      return `${new URL(leadUrl).origin}/hooks/chat`;
    } catch {
      /* некорректный URL вебхука — используем локальный прокси */
    }
  }
  return '/api/hooks/chat';
}

const CHAT_URL = resolveChatUrl();

const isSafeUrl = (url: string): boolean =>
  (url.startsWith('/') && !url.startsWith('//')) || url.startsWith(ALLOWED_ORIGIN);

function trimUrlPunctuation(raw: string): [string, string] {
  const m = raw.match(/^(.*?)([.,;:!?)]+)?$/);
  return [m?.[1] || raw, m?.[2] || ''];
}

function renderInline(line: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(https:\/\/future-erp\.ru\/[^\s<>()]+)|((?:^|(?<=[\s(\[«"—:]))\/(?:(?:en|es)\/)?(?:modules|blog|app|docs|privacy|consent)(?:\/[a-z0-9._-]+)*\/?)/gi;
  let last = 0;
  let idx = 0;
  for (const m of line.matchAll(pattern)) {
    const start = m.index ?? 0;
    if (start > last) nodes.push(line.slice(last, start));
    if (m[1]) {
      nodes.push(<strong key={`${keyPrefix}-b${idx++}`}>{m[1]}</strong>);
    } else if (m[2] && m[3]) {
      const [label, url] = [m[2], m[3]];
      if (isSafeUrl(url)) {
        const external = url.startsWith(ALLOWED_ORIGIN);
        nodes.push(
          <a key={`${keyPrefix}-a${idx++}`} href={url} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
            {label}
          </a>,
        );
      } else {
        nodes.push(m[0]);
      }
    } else if (m[4]) {
      const [url, trail] = trimUrlPunctuation(m[4]);
      nodes.push(
        <a key={`${keyPrefix}-u${idx++}`} href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>,
      );
      if (trail) nodes.push(trail);
    } else if (m[5]) {
      const [url, trail] = trimUrlPunctuation(m[5]);
      nodes.push(
        <a key={`${keyPrefix}-p${idx++}`} href={url}>
          {url}
        </a>,
      );
      if (trail) nodes.push(trail);
    }
    last = start + m[0].length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

function renderMessage(text: string): React.ReactNode {
  return text.split(/\n{2,}/).map((block, pIdx) => (
    <p key={pIdx}>
      {block.split('\n').map((line, lIdx) => (
        <React.Fragment key={lIdx}>
          {lIdx > 0 && <br />}
          {renderInline(line, `${pIdx}-${lIdx}`)}
        </React.Fragment>
      ))}
    </p>
  ));
}

export default function ChatWidget({ locale = DEFAULT_LOCALE }: { locale?: Locale }) {
  const c = getChatStrings(locale);
  const [open, setOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [customGreeting, setCustomGreeting] = React.useState<string | null>(null);
  const initialSession = React.useMemo(() => loadStoredSession(), []);
  const [messages, setMessages] = React.useState<ChatMsg[]>(initialSession.messages);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const nextId = React.useRef(initialSession.messages.length + 1);
  const sessionIdRef = React.useRef<string>(initialSession.sessionId);

  React.useEffect(() => {
    saveStoredSession(sessionIdRef.current, messages);
  }, [messages]);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const fabRef = React.useRef<HTMLButtonElement | null>(null);
  const trapRef = React.useRef<HTMLInputElement | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const configFetchedRef = React.useRef(false);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  React.useEffect(() => {
    if (!open || configFetchedRef.current) return;
    const ctrl = new AbortController();
    fetch(`${CHAT_URL}/config?locale=${encodeURIComponent(locale)}`, { signal: ctrl.signal })
      .then(res => (res.ok ? res.json() : null))
      .then((data: { greeting?: unknown } | null) => {
        configFetchedRef.current = true;
        if (data && typeof data.greeting === 'string' && data.greeting.trim()) {
          setCustomGreeting(data.greeting);
        }
      })
      .catch(() => {
        /* конфигурация опциональна — используем стандартное приветствие */
      });
    return () => ctrl.abort();
  }, [open, locale]);

  React.useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        fabRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  React.useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, messages, busy, error]);

  const streamReply = async (
    apiMessages: Array<{ role: 'user' | 'assistant'; content: string }>,
    botId: number,
    isContinuation: boolean,
  ) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const dropEmptyBot = () =>
      setMessages(prev => prev.filter(m => !(m.id === botId && !m.content)));
    const markTruncated = (flag: boolean) =>
      setMessages(prev => prev.map(m => (m.id === botId ? { ...m, truncated: flag } : m)));

    let gotText = false;
    try {
      const res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          sessionId: sessionIdRef.current || undefined,
          visitorName: typeof window !== 'undefined' ? getVisitorName() : undefined,
          pageUrl: typeof window !== 'undefined' ? window.location.pathname : undefined,
          locale,
          messages: buildApiMessages(apiMessages),
          stream: true,
          website: trapRef.current?.value ?? '',
        }),
      });

      if (!res.ok) {
        if (isContinuation) markTruncated(true);
        else dropEmptyBot();
        setError(res.status === 429 ? c.errRateLimit : res.status === 503 ? c.errUnavailable : c.errGeneric);
        return;
      }

      const ct = res.headers.get('content-type') ?? '';
      if (ct.includes('application/json')) {
        const data = (await res.json()) as { reply?: string; truncated?: boolean };
        if (typeof data.reply === 'string' && data.reply) {
          setMessages(prev =>
            prev.map(m =>
              m.id === botId
                ? { ...m, content: m.content + data.reply!, truncated: Boolean(data.truncated) }
                : m,
            ),
          );
        } else {
          if (isContinuation) markTruncated(true);
          else dropEmptyBot();
          setError(c.errGeneric);
        }
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        if (isContinuation) markTruncated(true);
        else dropEmptyBot();
        setError(c.errGeneric);
        return;
      }

      const decoder = new TextDecoder();
      let buf = '';
      let sawDone = false;
      let isTruncated = false;

      const handleLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload) return;
        if (payload === '[DONE]') {
          sawDone = true;
          return;
        }
        try {
          const parsed = JSON.parse(payload) as { delta?: string; reply?: string; truncated?: boolean };
          if (parsed.truncated === true) isTruncated = true;
          const chunk = parsed.delta ?? parsed.reply ?? '';
          if (chunk) {
            gotText = true;
            setMessages(prev => prev.map(m => (m.id === botId ? { ...m, content: m.content + chunk } : m)));
          }
        } catch {
          /* пропускаем неполный или служебный кадр */
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const rawLine of lines) handleLine(rawLine);
      }
      buf += decoder.decode();
      if (buf) {
        for (const rawLine of buf.split('\n')) handleLine(rawLine);
      }

      if (!gotText) {
        if (isContinuation) markTruncated(true);
        else dropEmptyBot();
        setError(c.errGeneric);
      } else if (isTruncated || !sawDone) {
        markTruncated(true);
      }
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (gotText) {
        markTruncated(true);
      } else {
        if (isContinuation) markTruncated(true);
        else dropEmptyBot();
        setError(c.errGeneric);
      }
    } finally {
      setBusy(false);
    }
  };

  const sendMessage = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    const userId = nextId.current++;
    const botId = nextId.current++;
    const cleaned = messages.map(m => (m.truncated ? { ...m, truncated: false } : m));
    const history = [...cleaned, { id: userId, role: 'user' as const, content: text }];

    setError(null);
    setInput('');
    setBusy(true);
    setMessages([...history, { id: botId, role: 'assistant', content: '' }]);
    await streamReply(history, botId, false);
  };

  const continueMessage = async (botId: number) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    setMessages(prev => prev.map(m => (m.id === botId ? { ...m, truncated: false } : m)));
    const apiMessages = [
      ...messages.map(({ role, content }) => ({ role, content })),
      { role: 'user' as const, content: c.continuePrompt },
    ];
    await streamReply(apiMessages, botId, true);
  };

  return (
    <div className="hc-root">
      {open && expanded && <div className="hc-backdrop" aria-hidden="true" onClick={() => setExpanded(false)} />}
      {open && (
        <section className={`hc-panel${expanded ? ' is-expanded' : ''}`} id="hc-panel" role="dialog" aria-label={c.title}>
          <header className="hc-head">
            <div className="hc-head-info">
              <span className="hc-badge" aria-hidden="true"><Sparkles size={18} /></span>
              <div>
                <h2 className="hc-title">{c.title}</h2>
                <p className="hc-sub">{c.subtitle}</p>
              </div>
            </div>
            <div className="hc-head-actions">
              <button
                type="button"
                className="hc-close hc-expand"
                aria-label={expanded ? c.collapse : c.expand}
                title={expanded ? c.collapse : c.expand}
                onClick={() => setExpanded(v => !v)}
              >
                {expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
              </button>
              <button type="button" className="hc-close" aria-label={c.close} onClick={() => { setOpen(false); setExpanded(false); }}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="hc-msgs" ref={listRef} aria-live="polite">
            <div className="hc-msg hc-msg-bot">
              <div className="hc-bubble"><p>{customGreeting || c.welcome}</p></div>
            </div>

            {messages.length === 0 && (
              <div className="hc-starters">
                {c.starters.map(q => (
                  <button key={q} type="button" className="hc-chip" onClick={() => void sendMessage(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}

            {messages.map((m, idx) => (
              <div key={m.id} className={`hc-msg ${m.role === 'user' ? 'hc-msg-user' : 'hc-msg-bot'}`}>
                <div className="hc-bubble">
                  {m.content ? renderMessage(m.content) : <span className="hc-thinking">{c.thinking}</span>}
                </div>
                {!busy && idx === messages.length - 1 && m.role === 'assistant' && m.truncated && (
                  <button type="button" className="hc-continue" onClick={() => void continueMessage(m.id)}>
                    <span>{c.continueBtn}</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}

            {error && (
              <div className="hc-err" role="alert">
                <span>{error}</span>
                <a className="hc-err-link" href="#request" onClick={() => setOpen(false)}>
                  {c.ctaRequest}
                </a>
              </div>
            )}
          </div>

          <footer className="hc-foot">
            <div className="hc-ctas">
              <a className="hc-cta-btn hc-cta-primary" href={APP_URL}>
                {c.ctaDemo}
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
              <a className="hc-cta-btn" href="#request" onClick={() => setOpen(false)}>
                {c.ctaRequest}
              </a>
            </div>

            <form
              className="hc-form"
              onSubmit={e => {
                e.preventDefault();
                void sendMessage(input);
              }}
            >
              <input ref={trapRef} className="hc-trap" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
              <input
                ref={inputRef}
                className="hc-input"
                type="text"
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder={c.placeholder}
                aria-label={c.placeholder}
                maxLength={800}
              />
              <button type="submit" className="hc-send" aria-label={c.send} disabled={busy || !input.trim()}>
                <SendHorizontal size={16} aria-hidden="true" />
              </button>
            </form>
            <p className="hc-disclaimer">{c.disclaimer}</p>
          </footer>
        </section>
      )}

      <button
        ref={fabRef}
        type="button"
        className="hc-fab"
        aria-expanded={open}
        aria-controls="hc-panel"
        onClick={() => setOpen(v => !v)}
      >
        {open ? <X size={18} aria-hidden="true" /> : <MessageSquare size={18} aria-hidden="true" />}
        <span>{c.fabLabel}</span>
      </button>
    </div>
  );
}
