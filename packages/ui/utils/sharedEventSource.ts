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
 * insecure context such as a remote session over plain http), or the browser
 * refuses them (a lock request rejected, say where the site may not store
 * data; a channel that cannot be made), each tab opens its own stream, as
 * before.
 *
 * A leader can be suspended without closing (a background tab frozen by the
 * browser, mobile Safari): it keeps the lock and sends nothing. So followers
 * ping the leader over the channel every few seconds; a hidden but running
 * leader answers (a message wakes it where its own timers would be throttled)
 * and any frame counts as an answer. A follower that hears nothing for
 * SILENT_MS takes a second lock, `ifAvailable`, and the one that gets it
 * stands in: it opens its own stream and relays it like a leader, until the
 * leader is heard again; then it steps down and asks for fresh first frames.
 * The lock is never stolen: a stolen leader would go on relaying when it
 * wakes. The stand-in lock can be granted late: a tab that heard a relayer
 * meanwhile lets it go. If the stand-in is suspended too (no answer for
 * 2 × SILENT_MS and the role refused), a tab opens its own stream and relays
 * it to no one, until a relayer is heard again. Each tab holds at most one
 * connection per URL.
 *
 * Each relayed connection has an id, announced (`open`) before its frames.
 * A follower takes frames of the connection it last heard announced only, so
 * the frames a woken leader had queued, which the stand-in already relayed,
 * are not applied twice.
 */

/** Lock and channel name prefix; the URL follows. Locks and channels are per origin. */
export const SHARED_EVENT_SOURCE_PREFIX = 'plannotator-sse:';

/** How often a follower pings the tab that relays the stream. */
export const PING_MS = 5_000;
/** A follower whose ping has gone unanswered this long stands in for the leader. */
export const SILENT_MS = 15_000;

/** The part of an EventSource the review pages use. */
export interface EventSourceLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type EventSourceCtorLike = new (url: string) => EventSourceLike;

interface LockManagerLike {
  request(
    name: string,
    options: { signal?: AbortSignal; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown>;
}

/** Time and a repeating timer; tests pass a fake clock. */
export interface ClockLike {
  now(): number;
  every(ms: number, fn: () => void): () => void;
}

const realClock: ClockLike = {
  now: () => Date.now(),
  every: (ms, fn) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
};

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
  clock?: ClockLike;
}

/** Who relays: the lock holder, or a follower standing in for a silent one. */
type Role = 'leader' | 'deputy';

/** What travels on the channel. `v` lets a later shape be ignored by an older tab. */
type Wire =
  | { v: 1; kind: 'open'; conn: string; from: Role }
  | { v: 1; kind: 'frame'; type: string; data: string; lastEventId: string; conn: string; from: Role }
  | { v: 1; kind: 'error'; conn: string; from: Role }
  | { v: 1; kind: 'join'; types: string[] }
  | { v: 1; kind: 'ping' }
  | { v: 1; kind: 'pong'; from: Role };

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

let connCount = 0;
/** An id for one relayed connection, unique across the origin's tabs. */
function newConnId(): string {
  connCount += 1;
  return `${Math.random().toString(36).slice(2, 10)}-${connCount}`;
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
  private stopDeputy: (() => void) | null = null;
  private stopPinging: (() => void) | null = null;
  private leading = false;
  private deputy = false;
  /** A follower that heard no relayer and could not stand in: its own stream, relayed to no one. */
  private ownStream = false;
  private closed = false;
  private rejoin = false;
  /** When the oldest ping no one has answered went out; null when the relaying tab was heard since. */
  private unansweredSince: number | null = null;
  /** When a relaying tab was last heard, and how many times: a stand-in granted late checks it. */
  private lastHeardAt: number;
  private heard = 0;
  /** The id of this tab's relayed connection, and the one a follower takes frames from. */
  private conn = '';
  private following: string | null = null;
  private readonly name: string;
  private readonly clock: ClockLike;

  constructor(url: string, env: SharedEventSourceEnv = browserEnv()) {
    this.url = url;
    this.env = env;
    this.name = SHARED_EVENT_SOURCE_PREFIX + url;
    this.clock = env.clock ?? realClock;
    this.lastHeardAt = this.clock.now();
    if (!env.locks || !env.channel) {
      this.openSource();
      return;
    }
    try {
      this.channel = env.channel(this.name);
    } catch {
      // A channel this page may not make: no sharing, its own stream.
      this.openSource();
      return;
    }
    this.channel.onmessage = (event) => this.receive(event.data);
    this.abort = new AbortController();
    try {
      env.locks
        .request(this.name, { signal: this.abort.signal }, () => this.lead())
        .catch(() => this.goAlone());
    } catch {
      this.goAlone();
      return;
    }
    this.stopPinging = this.clock.every(PING_MS, () => this.ping());
    // Handlers are set right after `new`: ask for the first frames once they are.
    queueMicrotask(() => {
      if (this.closed || this.leading || !this.channel || !this.wantsFrames()) return;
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
    this.stopDeputy?.();
    this.stopPinging?.();
    this.abort?.abort();
    this.channel?.close();
    this.channel = null;
  }

  private wantsFrames(): boolean {
    return this.onmessage !== null || [...this.listeners.values()].some((set) => set.size > 0);
  }

  /** The tab that relays the stream, if this one does. */
  private role(): Role | null {
    return this.leading ? 'leader' : this.deputy ? 'deputy' : null;
  }

  private lead(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.stopDeputy?.();
    this.ownStream = false;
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

  /**
   * The browser refused the lock (or the request threw): no sharing for this
   * tab. It stops listening to the channel and opens its own stream, so its
   * handlers, the polling fallbacks and the client lease work as before.
   */
  private goAlone(): void {
    if (this.closed || this.leading) return;
    this.stopPinging?.();
    this.stopPinging = null;
    this.stopDeputy?.();
    this.channel?.close();
    this.channel = null;
    if (!this.source) this.openSource();
  }

  /** A follower's ping; stands in for a leader silent for SILENT_MS. */
  private ping(): void {
    if (this.closed || this.leading || !this.channel) return;
    const now = this.clock.now();
    if (!this.deputy && !this.ownStream && this.unansweredSince !== null && now - this.unansweredSince >= SILENT_MS) {
      this.unansweredSince = null;
      this.standIn();
    }
    if (this.unansweredSince === null) this.unansweredSince = now;
    this.post({ v: 1, kind: 'ping' });
  }

  /**
   * Relay the stream while the leader is silent, if no other follower already
   * does. The lock can be granted later than asked: if a relaying tab was
   * heard meanwhile, it is let go at once. Refused while nothing has been
   * heard for 2 × SILENT_MS (the stand-in is suspended too), this tab opens a
   * stream of its own and relays it to no one.
   */
  private standIn(): void {
    const locks = this.env.locks;
    if (!locks) return;
    const heardBefore = this.heard;
    try {
      locks
        .request(`${this.name}:deputy`, { ifAvailable: true }, (lock) => {
          if (this.closed || this.leading || !this.channel || this.heard !== heardBefore) return Promise.resolve();
          if (lock === null) {
            if (this.clock.now() - this.lastHeardAt >= 2 * SILENT_MS) this.openOwn();
            return Promise.resolve();
          }
          this.ownStream = false;
          this.deputy = true;
          this.openSource();
          return new Promise<void>((resolve) => {
            this.stopDeputy = () => {
              this.deputy = false;
              this.stopDeputy = null;
              if (!this.leading) this.closeSource();
              resolve();
            };
          });
        })
        .catch(() => {});
    } catch {
      // No second lock: keep following.
    }
  }

  /** The leader is back: stop relaying and have it connect again, so every tab gets fresh first frames. */
  private stepDown(): void {
    this.stopDeputy?.();
    this.following = null;
    if (this.wantsFrames()) this.post({ v: 1, kind: 'join', types: [...this.types] });
  }

  /** No relayer to hear and none to become: this tab's own stream, relayed to no one. */
  private openOwn(): void {
    this.ownStream = true;
    this.following = null;
    this.openSource();
  }

  /** A relaying tab is heard again: back to following it, with fresh first frames. */
  private leaveOwn(): void {
    this.ownStream = false;
    this.closeSource();
    if (this.wantsFrames()) this.post({ v: 1, kind: 'join', types: [...this.types] });
  }

  private openSource(): void {
    this.closeSource();
    const source = this.env.open(this.url);
    this.source = source;
    this.attached.clear();
    const from = this.role();
    if (from) {
      // Announced before any of its frames: followers take frames of this connection only.
      this.conn = newConnId();
      this.post({ v: 1, kind: 'open', conn: this.conn, from });
    }
    const conn = this.conn;
    source.onmessage = (event) => this.fromSource('message', event);
    source.onerror = () => {
      if (this.source !== source) return;
      const role = this.role();
      if (role) this.post({ v: 1, kind: 'error', conn, from: role });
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
    const from = this.role();
    // A tab alone (refused the lock, or on its own stream) does not relay: other tabs have their leader.
    if (from) this.post({ v: 1, kind: 'frame', type, data, lastEventId, conn: this.conn, from });
    this.deliver(type, data, lastEventId);
  }

  private receive(value: unknown): void {
    if (this.closed || !isWire(value)) return;
    const role = this.role();
    if (value.kind === 'ping') {
      if (role) this.post({ v: 1, kind: 'pong', from: role });
      return;
    }
    if (value.kind === 'join') {
      if (!role || !Array.isArray(value.types)) return;
      for (const type of value.types) {
        if (typeof type !== 'string' || type === 'message') continue;
        this.types.add(type);
        this.attach(type);
      }
      this.scheduleReopen();
      return;
    }
    // A leader hears only its own stream: anything else is an old leader's last frame, or a deputy's.
    if (this.leading) return;
    // A relaying tab is alive (an answer, an announcement or a frame, stale or not).
    this.heard++;
    this.lastHeardAt = this.clock.now();
    this.unansweredSince = null;
    const from = (value as { from?: unknown }).from;
    if (this.deputy) {
      // Relaying its own stream; the leader is back once it is heard.
      if (from !== 'deputy') this.stepDown();
      return;
    }
    if (this.ownStream) {
      this.leaveOwn();
      return;
    }
    const conn = (value as { conn?: unknown }).conn;
    if (value.kind === 'open') {
      if (typeof conn === 'string') this.following = conn;
      return;
    }
    // Only the connection last announced: a woken leader's queued frames, or
    // a stand-in's after the leader is back, were delivered already.
    if (typeof conn !== 'string' || conn !== this.following) return;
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
      if (this.closed || !this.role()) return;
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
