/** The browser's pieces and the server's stream as sharedEvents.test.ts fakes them (what each keeps to is said there). */
import { afterEach, expect } from 'bun:test';
import type { InboxEventFrame, InboxEventHandlers, InboxEventWindow } from './api';
import { dispatchInboxFrame } from './api';
import {
  EVENTS_LOCK,
  subscribeSharedInboxEvents,
  type SharedEventsEnv,
} from './sharedEvents';

export const tick = () => new Promise<void>((done) => setTimeout(done, 0));
export async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick();
}

export interface Waiter {
  tab: number;
  callback: () => unknown;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
}

export class FakeLocks {
  held = new Map<string, { tab: number; release: () => void; steal: () => void }>();
  queues = new Map<string, Waiter[]>();
  dead = new Set<number>();
  /** A paused tab's main thread runs nothing: what the locks tell it waits (`resume`). */
  paused = new Map<number, (() => void)[]>();
  steals = 0;

  /** Run `fn` in `tab`'s main thread: at once, or when it resumes. */
  run(tab: number, fn: () => void): void {
    const waiting = this.paused.get(tab);
    if (waiting) waiting.push(fn);
    else fn();
  }

  managerFor(tab: number) {
    return {
      request: (name: string, options: { signal?: AbortSignal; steal?: boolean }, callback: () => unknown): Promise<unknown> =>
        new Promise((resolve, reject) => {
          if (this.dead.has(tab)) return;
          if (options.signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
          const waiter: Waiter = { tab, callback, resolve, reject, signal: options.signal };
          if (options.steal) {
            // Take the lock now: the holder's request rejects (AbortError) and the lock is free for this one, first in line.
            this.steals += 1;
            this.held.get(name)?.steal();
            const queue = this.queues.get(name) ?? [];
            queue.unshift(waiter);
            this.queues.set(name, queue);
            this.pump(name);
            return;
          }
          const queue = this.queues.get(name) ?? [];
          queue.push(waiter);
          this.queues.set(name, queue);
          options.signal?.addEventListener('abort', () => {
            const q = this.queues.get(name) ?? [];
            const at = q.indexOf(waiter);
            if (at >= 0) {
              q.splice(at, 1);
              reject(new DOMException('aborted', 'AbortError'));
            }
          });
          this.pump(name);
        }),
    };
  }

  private pump(name: string): void {
    if (this.held.has(name)) return;
    const queue = this.queues.get(name) ?? [];
    const next = queue.shift();
    if (!next) return;
    let released = false;
    let stolen = false;
    const release = () => {
      if (released) return;
      released = true;
      if (this.held.get(name)?.release === release) this.held.delete(name);
      setTimeout(() => this.pump(name), 0);
    };
    const steal = () => {
      if (released) return;
      stolen = true;
      released = true;
      this.held.delete(name);
      this.run(next.tab, () => next.reject(new DOMException('stolen', 'AbortError')));
    };
    this.held.set(name, { tab: next.tab, release, steal });
    // Granted a task later, as the browser does.
    setTimeout(() => {
      this.run(next.tab, () => {
        if (this.dead.has(next.tab) || stolen) return release();
        let out: unknown;
        try {
          out = next.callback();
        } catch (error) {
          release();
          return next.reject(error);
        }
        Promise.resolve(out).then(
          (value) => {
            if (stolen) return;
            release();
            next.resolve(value);
          },
          (error) => {
            if (stolen) return;
            release();
            next.reject(error);
          },
        );
      });
    }, 0);
  }

  /** The tab is gone: every lock it holds is freed, its queued requests dropped. */
  kill(tab: number): void {
    this.dead.add(tab);
    for (const [name, queue] of this.queues) this.queues.set(name, queue.filter((w) => w.tab !== tab));
    for (const holder of [...this.held.values()]) if (holder.tab === tab) holder.release();
  }

  holder(name: string): number | null {
    return this.held.get(name)?.tab ?? null;
  }
}
export class FakeHub {
  channels = new Set<FakeChannel>();
  constructor(readonly locks: FakeLocks) {}
  open(tab: number): FakeChannel {
    const channel = new FakeChannel(this, tab);
    this.channels.add(channel);
    return channel;
  }
  kill(tab: number): void {
    for (const c of this.channels) if (c.tab === tab) this.channels.delete(c);
  }
}

export class FakeChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  constructor(
    private hub: FakeHub,
    readonly tab: number,
  ) {}
  postMessage(message: unknown): void {
    if (this.closed) throw new Error('closed');
    const data = structuredClone(message);
    for (const other of this.hub.channels) {
      if (other === this) continue;
      setTimeout(() => {
        this.hub.locks.run(other.tab, () => {
          if (!other.closed && this.hub.channels.has(other)) other.onmessage?.({ data });
        });
      }, 0);
    }
  }
  close(): void {
    this.closed = true;
    this.hub.channels.delete(this);
  }
}

/** The server: a store of lines with one seq counter, and the streams open on it. */
export class FakeServer {
  constructor(readonly locks: FakeLocks) {}
  seq = 0;
  lines: { seq: number; kind: string }[] = [];
  streams = new Set<{ tab: number; stalled: boolean; push: (frame: InboxEventFrame) => void }>();
  opened: { tab: number; cursor: number }[] = [];
  /** Tabs whose new streams are born silent (a broken connection on that tab, or a proxy holding every stream back). */
  stalledTabs = new Set<number>();
  stallEverything = false;

  /**
   * The tab's open streams go silent and stay open: a dead connection nothing closed. `andNew`: its next streams too,
   * until `heal`. A silent stream passes on nothing, not even the heartbeat.
   */
  stall(tab: number | 'all', options: { andNew?: boolean } = {}): void {
    for (const stream of this.streams) if (tab === 'all' || stream.tab === tab) stream.stalled = true;
    if (options.andNew && tab === 'all') this.stallEverything = true;
    else if (options.andNew) this.stalledTabs.add(tab as number);
  }
  /** New streams work again (the silent ones stay silent, as dead sockets do). */
  heal(): void {
    this.stalledTabs.clear();
    this.stallEverything = false;
  }

  write(count = 1): number[] {
    const written: number[] = [];
    for (let i = 0; i < count; i++) {
      const line = { seq: ++this.seq, kind: 'message' };
      this.lines.push(line);
      written.push(line.seq);
      for (const stream of this.streams) stream.push(this.frameOf(line));
    }
    return written;
  }
  frameOf(line: { seq: number; kind: string }): InboxEventFrame {
    return { name: 'record', id: String(line.seq), data: JSON.stringify({ seq: line.seq, kind: line.kind, id: `m${line.seq}`, message: { id: `m${line.seq}` } }) };
  }
  broadcast(name: InboxEventFrame['name'], data: string): void {
    for (const stream of this.streams) stream.push({ name, data, id: null });
  }
  open(tab: number, cursor: number, onFrame: (frame: InboxEventFrame) => void): () => void {
    this.opened.push({ tab, cursor });
    let open = true;
    const stream = {
      tab,
      stalled: this.stallEverything || this.stalledTabs.has(tab),
      // Frames arrive a task later, in order, like a socket.
      push: (frame: InboxEventFrame) => {
        if (stream.stalled) return;
        setTimeout(() => this.locks.run(tab, () => open && !stream.stalled && onFrame(frame)), 0);
      },
    };
    stream.push({ name: 'hello', data: JSON.stringify({ serverSession: 's', cursor: this.seq }), id: null });
    for (const line of this.lines) if (line.seq > cursor) stream.push(this.frameOf(line));
    this.streams.add(stream);
    return () => {
      open = false;
      this.streams.delete(stream);
    };
  }
  closeTab(tab: number): void {
    for (const s of [...this.streams]) if (s.tab === tab) this.streams.delete(s);
  }
}

export interface Tab {
  id: number;
  win: InboxEventWindow;
  records: number[];
  connects: number;
  status: number;
  reach: number;
  deliveries: number;
  drafts: (string | null)[];
  gone: { window: string; unloading: boolean }[];
  /** The page read its list and open thread again (`onCatchUp`). */
  listCatchUps: number;
  /** What `onLive` said, in order (`false`: "Reconnecting…" shows). */
  live: boolean[];
  visible: boolean;
  doc: EventTarget;
  win2: EventTarget;
  unsubscribe: () => void;
}

export class World {
  locks = new FakeLocks();
  hub = new FakeHub(this.locks);
  server = new FakeServer(this.locks);
  /** Catch-ups fail while this is set (the Inbox restarting). */
  catchUpFails = false;
  /** Timings every tab gets (the leader check, the catch-up retry). */
  timing: SharedEventsEnv['timing'] = { pingEveryMs: 40, hiddenPingEveryMs: 150, pongTimeoutMs: 30, retryMs: 20, retryMaxMs: 80 };
  tabs = new Map<number, Tab>();
  killed: Tab[] = [];
  gone: { by: number; window: string; unloading: boolean }[] = [];
  catchUps: { tab: number; cursor: number }[] = [];
  catchUpDelayMs = 0;
  next = 1;

  open(cursor = this.server.seq, options: { visible?: boolean; liveTimers?: SharedEventsEnv['liveTimers'] } = {}): Tab {
    const id = this.next++;
    const tab: Tab = {
      id,
      win: { id: `w-tab-${String(id).padStart(4, '0')}`, permission: 'granted', origin: 'http://localhost:1' },
      records: [],
      connects: 0,
      status: 0,
      reach: 0,
      deliveries: 0,
      drafts: [],
      gone: [],
      listCatchUps: 0,
      live: [],
      visible: options.visible ?? false,
      doc: new EventTarget(),
      win2: new EventTarget(),
      unsubscribe: () => {},
    };
    const handlers: InboxEventHandlers = {
      onRecord: (event) => {
        if (event) tab.records.push(event.seq);
      },
      onStatus: () => {
        tab.status += 1;
      },
      onReach: () => {
        tab.reach += 1;
      },
      onDeliveries: () => {
        tab.deliveries += 1;
      },
      onDrafts: (thread) => tab.drafts.push(thread),
      onConnect: () => {
        tab.connects += 1;
      },
      onCatchUp: () => {
        tab.listCatchUps += 1;
      },
      onLive: (live) => tab.live.push(live),
    };
    const env: SharedEventsEnv = {
      locks: this.locks.managerFor(id),
      channel: () => this.hub.open(id),
      open: (c, onFrame) => this.server.open(id, c, onFrame),
      catchUp: async (c) => {
        // The server answers with the lines as they are when the request reaches it; the answer can then be slow.
        await tick();
        if (this.catchUpFails && this.catchUpDelayMs === 0) {
          this.catchUps.push({ tab: id, cursor: c });
          throw new Error('down');
        }
        this.catchUps.push({ tab: id, cursor: c });
        const frames = this.server.lines.filter((line) => line.seq > c).map((line) => this.server.frameOf(line));
        if (this.catchUpDelayMs > 0) await new Promise((done) => setTimeout(done, this.catchUpDelayMs));
        // A slow answer fails at its end (the Inbox went away meanwhile).
        if (this.catchUpFails) {
          this.catchUps.push({ tab: id, cursor: c });
          throw new Error('down');
        }
        return frames;
      },
      dispatch: dispatchInboxFrame,
      sendGone: (window, unloading) => {
        tab.gone.push({ window, unloading });
        this.gone.push({ by: id, window, unloading });
      },
      lifecycle: { document: tab.doc, window: tab.win2 },
      isVisible: () => tab.visible,
      timing: this.timing,
      liveTimers: options.liveTimers,
    };
    tab.unsubscribe = subscribeSharedInboxEvents(cursor, handlers, tab.win, env);
    this.tabs.set(id, tab);
    return tab;
  }

  /** The tab closes normally: pagehide, then the page goes (its locks freed). */
  close(tab: Tab): void {
    const event = new Event('pagehide') as Event & { persisted: boolean };
    Object.defineProperty(event, 'persisted', { value: false });
    tab.win2.dispatchEvent(event);
    tab.unsubscribe();
    this.kill(tab);
  }

  /** The tab crashes: nothing of it runs again (its subscription ends after the test, so none reaches the next one). */
  kill(tab: Tab): void {
    this.locks.kill(tab.id);
    this.hub.kill(tab.id);
    this.server.closeTab(tab.id);
    this.tabs.delete(tab.id);
    this.killed.push(tab);
  }

  leader(): number | null {
    return this.locks.holder(EVENTS_LOCK);
  }

  /** The tab's main thread stops (a debugger, a long script): nothing of it runs until `resume`. No freeze event. */
  pause(tab: Tab): void {
    if (!this.locks.paused.has(tab.id)) this.locks.paused.set(tab.id, []);
  }
  resume(tab: Tab): void {
    const waiting = this.locks.paused.get(tab.id) ?? [];
    this.locks.paused.delete(tab.id);
    for (const fn of waiting) fn();
  }
}

let worlds: World[] = [];
afterEach(() => {
  for (const world of worlds) for (const tab of [...world.tabs.values(), ...world.killed]) tab.unsubscribe();
  worlds = [];
});
export function world(): World {
  const w = new World();
  worlds.push(w);
  return w;
}

/** Every record after `from` up to the server's seq, once and in order. */
export function expectAll(tab: Tab, from: number, to: number): void {
  const want = Array.from({ length: to - from }, (_, i) => from + i + 1);
  expect(tab.records).toEqual(want);
}
