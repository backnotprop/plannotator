/**
 * One event stream per URL for every tab of an origin (#4218).
 *
 * A plan, annotate or code review tab holds a few EventSource streams for its
 * whole life (external annotations, file watches, the annotate client lease,
 * agent jobs). Each holds one HTTP/1.1 connection, and a browser allows six
 * per host, so two tabs of the same review used them all and a decision POST
 * (Approve, Send Feedback) waited in the browser's queue forever.
 *
 * `SharedEventSource` is a drop-in for `new EventSource(url)`. The tabs of one
 * origin that open the same URL elect a leader with a Web Lock (one lock per
 * URL, held while the tab leads): the leader opens the real stream and passes
 * every frame on over a `BroadcastChannel`; the others only listen. However
 * many tabs are open, each stream URL holds one connection.
 *
 * These streams start each connection with the state as it is (a snapshot, a
 * `ready`), so a tab that starts listening after the leader connected asks
 * for it (`join`) and the leader opens its stream again: every tab gets the
 * fresh first frames, which its handlers already treat as a reconnect. A
 * subscriber with no handlers (the client lease: the connection itself is the
 * signal) does not ask. When the leader closes or its tab goes away the
 * browser frees the lock and the next tab in the queue opens the stream.
 *
 * The Inbox shares its one stream the same way (packages/inbox/sharedEvents.ts)
 * with what an Inbox needs on top (a seq cursor, catch-up, window presence);
 * these streams have no cursor, so a fresh connection is the catch-up.
 *
 * Where Web Locks or BroadcastChannel is missing (an older browser, an
 * insecure context such as a remote session over plain http) each tab opens
 * its own stream, as before.
 */

/** Lock and channel name prefix; the URL follows. Locks and channels are per origin. */
export const SHARED_EVENT_SOURCE_PREFIX = 'plannotator-sse:';

/** The part of an EventSource the review pages use. */
export interface EventSourceLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type EventSourceCtorLike = new (url: string) => EventSourceLike;

interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<unknown>): Promise<unknown>;
}

interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/** What the module needs from the page; tests pass fakes. */
export interface SharedEventSourceEnv {
  locks: LockManagerLike | null;
  channel: ((name: string) => ChannelLike) | null;
  open: (url: string) => EventSourceLike;
}

/** What travels on the channel. `v` lets a later shape be ignored by an older tab. */
type Wire =
  | { v: 1; kind: 'frame'; type: string; data: string; lastEventId: string }
  | { v: 1; kind: 'error' }
  | { v: 1; kind: 'join'; types: string[] };

function browserEnv(): SharedEventSourceEnv {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  const locks = nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
  const channel = typeof BroadcastChannel === 'function' ? (name: string) => new BroadcastChannel(name) as unknown as ChannelLike : null;
  return {
    locks,
    channel,
    open: (url) => new EventSource(url) as unknown as EventSourceLike,
  };
}

function messageEvent(type: string, data: string, lastEventId: string): MessageEvent {
  if (typeof MessageEvent === 'function') return new MessageEvent(type, { data, lastEventId });
  return { type, data, lastEventId } as MessageEvent;
}

function isWire(value: unknown): value is Wire {
  return !!value && typeof value === 'object' && (value as { v?: unknown }).v === 1 && typeof (value as { kind?: unknown }).kind === 'string';
}

export class SharedEventSource implements EventSourceLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  private readonly url: string;
  private readonly env: SharedEventSourceEnv;
  private readonly listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  /** Named event types any tab listens for; the leader's stream forwards each. */
  private readonly types = new Set<string>();
  private readonly attached = new Set<string>();
  private source: EventSourceLike | null = null;
  private channel: ChannelLike | null = null;
  private abort: AbortController | null = null;
  private stopLeading: (() => void) | null = null;
  private leading = false;
  private closed = false;
  private rejoin = false;

  constructor(url: string, env: SharedEventSourceEnv = browserEnv()) {
    this.url = url;
    this.env = env;
    if (!env.locks || !env.channel) {
      this.openSource();
      return;
    }
    const name = SHARED_EVENT_SOURCE_PREFIX + url;
    this.channel = env.channel(name);
    this.channel.onmessage = (event) => this.receive(event.data);
    this.abort = new AbortController();
    env.locks
      .request(name, { signal: this.abort.signal }, () => this.lead())
      .catch(() => {});
    // Handlers are set right after `new`: ask for the first frames once they are.
    queueMicrotask(() => {
      if (this.closed || this.leading || !this.wantsFrames()) return;
      this.post({ v: 1, kind: 'join', types: [...this.types] });
    });
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
    if (type === 'message') return;
    this.types.add(type);
    this.attach(type);
  }

  removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeSource();
    this.stopLeading?.();
    this.abort?.abort();
    this.channel?.close();
    this.channel = null;
  }

  private wantsFrames(): boolean {
    return this.onmessage !== null || [...this.listeners.values()].some((set) => set.size > 0);
  }

  private lead(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.leading = true;
    this.openSource();
    return new Promise<void>((resolve) => {
      this.stopLeading = () => {
        this.leading = false;
        this.stopLeading = null;
        resolve();
      };
    });
  }

  private openSource(): void {
    const source = this.env.open(this.url);
    this.source = source;
    this.attached.clear();
    source.onmessage = (event) => this.fromSource('message', event);
    source.onerror = () => {
      if (this.source !== source) return;
      this.post({ v: 1, kind: 'error' });
      this.deliverError();
    };
    for (const type of this.types) this.attach(type);
  }

  private closeSource(): void {
    const source = this.source;
    this.source = null;
    if (!source) return;
    source.onmessage = null;
    source.onerror = null;
    source.close();
  }

  private attach(type: string): void {
    const source = this.source;
    if (!source || this.attached.has(type)) return;
    this.attached.add(type);
    source.addEventListener(type, (event) => {
      if (this.source === source) this.fromSource(type, event);
    });
  }

  private fromSource(type: string, event: MessageEvent): void {
    const data = typeof event.data === 'string' ? event.data : String(event.data);
    const lastEventId = event.lastEventId ?? '';
    this.post({ v: 1, kind: 'frame', type, data, lastEventId });
    this.deliver(type, data, lastEventId);
  }

  private receive(value: unknown): void {
    if (this.closed || !isWire(value)) return;
    if (value.kind === 'join') {
      if (!this.leading) return;
      for (const type of value.types) {
        if (typeof type !== 'string' || type === 'message') continue;
        this.types.add(type);
        this.attach(type);
      }
      this.scheduleReopen();
      return;
    }
    // A leader hears only its own stream: anything else is an old leader's last frame.
    if (this.leading) return;
    if (value.kind === 'error') this.deliverError();
    else if (value.kind === 'frame' && typeof value.type === 'string' && typeof value.data === 'string') {
      this.deliver(value.type, value.data, typeof value.lastEventId === 'string' ? value.lastEventId : '');
    }
  }

  /**
   * Reconnect for a joining tab. Not on a timer: a hidden leader's timers are
   * throttled (to once a minute after a while), and the joining tab would
   * wait that long for its first frames. Joins that arrive together cost one.
   */
  private scheduleReopen(): void {
    if (this.rejoin) return;
    this.rejoin = true;
    queueMicrotask(() => {
      this.rejoin = false;
      if (this.closed || !this.leading) return;
      this.closeSource();
      this.openSource();
    });
  }

  private deliver(type: string, data: string, lastEventId: string): void {
    const event = messageEvent(type, data, lastEventId);
    if (type === 'message') this.onmessage?.(event);
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  private deliverError(): void {
    const event = typeof Event === 'function' ? new Event('error') : ({ type: 'error' } as Event);
    this.onerror?.(event);
  }

  private post(message: Wire): void {
    try {
      this.channel?.postMessage(message);
    } catch {
      // A closed channel: this tab is going away.
    }
  }
}
