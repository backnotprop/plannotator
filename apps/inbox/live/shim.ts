/**
 * A live preview (prototype): the window of one commit, running in a sandboxed frame with no server. Every request is
 * answered from a recording of a test Inbox; nothing is sent anywhere. The frame's hash says which state and theme:
 * `#state=<id>&theme=dark`. The page tells its host which states it has (`live:states`).
 */
interface Recorded {
  status: number;
  type: string;
  body: string;
  b64?: boolean;
}
interface LiveState {
  label: string;
  responses: Record<string, Recorded>;
  events: { type: string; data: string }[];
  stored?: [string, string][];
  cookie?: string;
  /** What the Inbox answered the press that led here (the look). */
  answer?: unknown;
}
interface Recording {
  chat: string;
  order: string[];
  states: Record<string, LiveState>;
}

const recording = (window as unknown as { __liveRecording: Recording }).__liveRecording;
// A frame the try link built has no address of its own: its state and theme are written into it.
const params = new URLSearchParams(((window as unknown as { __liveHash?: string }).__liveHash ?? location.hash).slice(1));
const stateId = params.get('state') && recording.states[params.get('state')!] ? params.get('state')! : recording.order[0]!;
const theme = params.get('theme') === 'light' ? 'light' : 'dark';
let state = recording.states[stateId]!;

// A sandboxed page has no storage and no cookies: keep both in memory.
const memory = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
};
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { configurable: true, value: memory() });
for (const [k, v] of state.stored ?? []) window.localStorage.setItem(k, v);
const recorded = (state.cookie ?? '').split('; ').filter(Boolean).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as [string, string]);
// The theme picked above the preview wins over the recorded one.
const cookies = new Map<string, string>([...recorded, ['plannotator-inbox-sidebar-open', 'false'], ['plannotator-theme', theme], ['plannotator-color-theme', 'plannotator']]);
Object.defineProperty(document, 'cookie', {
  configurable: true,
  get: () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
  set: (line: string) => {
    const [pair] = line.split(';');
    const at = pair!.indexOf('=');
    cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
  },
});
Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const find = (method: string, url: URL): Recorded | undefined => {
  const exact = state.responses[`${method} ${url.pathname}${url.search}`];
  if (exact) return exact;
  const prefix = `${method} ${url.pathname}`;
  const key = Object.keys(state.responses).find((k) => k === prefix || k.startsWith(`${prefix}?`));
  return key ? state.responses[key] : undefined;
};
const urlOf = (value: string) => new URL(value, 'http://preview.invalid/');
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : null;
  const url = urlOf(request ? request.url : String(input));
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    const hit = find('GET', url);
    if (!hit) return json({ error: 'Not in this preview.', code: 'not_found' }, 404);
    let body: string | Uint8Array = hit.b64 ? bytes(hit.body) : hit.body;
    // The theme picked above the preview wins over the recorded one.
    if (typeof body === 'string' && url.pathname === '/api/inbox/settings') {
      const model = JSON.parse(body);
      if (model.theme) model.theme.mode = theme;
      body = JSON.stringify(model);
    }
    return new Response(method === 'HEAD' ? null : (body as BodyInit), { status: hit.status, headers: { 'Content-Type': hit.type } });
  }
  const thread = /^\/api\/inbox\/threads\/([^/]+)\/draft$/.exec(url.pathname)?.[1];
  if (thread) {
    const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { body?: string };
    const kept = find('GET', url);
    const draft = kept ? (JSON.parse(kept.body) as { draft: Record<string, unknown> | null }).draft : null;
    const now = new Date().toISOString();
    return json({ draft: { v: 1, thread_id: decodeURIComponent(thread), created_at: now, ...draft, body: sent.body ?? '', updated_at: now } });
  }
  // Looks good and its Undo move to what the test Inbox showed after that press.
  if (/\/messages\/[^/]+\/look$/.test(url.pathname) && recording.states.good) {
    const good = (JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { good?: boolean }).good !== false;
    state = recording.states[good ? 'good' : recording.order[0]!]!;
    setTimeout(() => sources.forEach((source) => source.replay()), 50);
    return json(good ? (recording.states.good.answer ?? {}) : { look: null });
  }
  if (/\/reply$/.test(url.pathname)) return json({ error: 'This is a preview. Nothing is sent.', code: 'preview' }, 400);
  return json({});
};

const sources = new Set<RecordedEvents>();

class RecordedEvents extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 1;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  constructor(readonly url: string) {
    super();
    sources.add(this);
    setTimeout(() => {
      const open = new Event('open');
      this.onopen?.(open);
      this.dispatchEvent(open);
      this.replay();
    }, 30);
  }
  replay() {
    for (const { type, data } of state.events) {
      const event = new MessageEvent(type, { data });
      if (type === 'message') this.onmessage?.(event);
      this.dispatchEvent(event);
    }
  }
  close() {
    this.readyState = 2;
    sources.delete(this);
  }
}
Object.defineProperty(window, 'EventSource', { configurable: true, value: RecordedEvents });

// Pictures load by `src`, not by fetch: give each recorded one its bytes.
const inline = (el: Element) => {
  const src = el.getAttribute('src');
  if (!src || src.startsWith('data:') || src.startsWith('blob:')) return;
  const hit = find('GET', urlOf(src));
  if (hit?.b64) el.setAttribute('src', `data:${hit.type};base64,${hit.body}`);
};
new MutationObserver((changes) => {
  for (const change of changes) {
    if (change.type === 'attributes') inline(change.target as Element);
    else for (const node of change.addedNodes) if (node instanceof Element) [node, ...node.querySelectorAll('img,video,source')].forEach((el) => el.hasAttribute('src') && inline(el));
  }
}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });

window.parent.postMessage({ type: 'live:states', states: recording.order.map((id) => ({ id, label: recording.states[id]!.label })), state: stateId }, '*');
// A built frame cannot take a new path; only its hash moves.
for (const name of ['pushState', 'replaceState'] as const) {
  const own = history[name].bind(history);
  history[name] = (data: unknown, unused: string, url?: string | URL | null) => {
    try {
      own(data, unused, url);
    } catch {
      // It has no address to change: keep the state and move only the hash.
      own(data, unused);
      const hash = String(url ?? '').split('#')[1];
      if (hash !== undefined && location.hash !== `#${hash}`) location.hash = hash;
    }
  };
}
history.replaceState(null, '', `/#thread=${recording.chat}`);
