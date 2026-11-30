/**
 * Two tabs of one review used to hold two connections per stream, and with
 * three streams a tab the browser's six connections per host were gone: the
 * Approve POST queued forever (#4218). These pin the sharing: one connection
 * per stream URL for all tabs, every tab still gets every frame (and a late
 * tab the stream's first frames), and the stream moves to another tab when
 * its leader goes.
 */
import { describe, expect, test } from "bun:test";
import { SharedEventSource, type EventSourceLike, type SharedEventSourceEnv } from "./sharedEventSource";

class FakeSource implements EventSourceLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private named = new Map<string, Array<(event: MessageEvent) => void>>();
  /** A frozen tab's frames wait in its queue and run when it thaws, as the browser's do. */
  constructor(readonly url: string, private readonly tab?: { frozen: boolean; held: Array<() => void> }) {}
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.named.set(type, [...(this.named.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
  emit(data: string, type = "message"): void {
    if (this.closed) throw new Error("frame on a closed source");
    const event = { type, data, lastEventId: "" } as MessageEvent;
    const dispatch = () => {
      if (type === "message") this.onmessage?.(event);
      for (const listener of this.named.get(type) ?? []) listener(event);
    };
    if (this.tab?.frozen) this.tab.held.push(dispatch);
    else dispatch();
  }
  fail(): void {
    this.onerror?.({ type: "error" } as Event);
  }
}

/** A tab's state the browser controls: a frozen tab runs no timers and gets no messages until it thaws. */
interface Tab {
  frozen: boolean;
  held: Array<() => void>;
}

interface TabOptions {
  tab?: Tab;
  /** The browser refuses the lock request (SecurityError where the site may not store data). */
  refuseLocks?: boolean;
  /** `new BroadcastChannel` throws (an opaque origin). */
  channelThrows?: boolean;
}

/** One origin: a lock manager, a channel hub, a clock and the server's connections, shared by its tabs. */
function origin() {
  const held = new Set<string>();
  const queues = new Map<string, Array<{ run: () => void; signal?: AbortSignal }>>();
  const grant = (name: string) => {
    if (held.has(name)) return;
    const next = queues.get(name)?.shift();
    if (!next) return;
    held.add(name);
    next.run();
  };
  let now = 0;
  const timers: Array<{ ms: number; fn: () => void; next: number; tab: Tab; on: boolean }> = [];
  const clockFor = (tab: Tab) => ({
    now: () => now,
    every(ms: number, fn: () => void) {
      const timer = { ms, fn, next: now + ms, tab, on: true };
      timers.push(timer);
      return () => {
        timer.on = false;
      };
    },
  });
  /** Let `ms` pass, firing each running tab's timers in order. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.on && t.next <= end).sort((x, y) => x.next - y.next)[0];
      if (!due) break;
      now = due.next;
      due.next += due.ms;
      if (!due.tab.frozen) due.fn();
      await flush();
    }
    now = end;
  };
  const late = { on: false, waiting: [] as Array<() => void> };
  const grantLate = async () => {
    for (const run of late.waiting.splice(0)) run();
    await flush();
  };
  const locks = {
    request(name: string, options: { signal?: AbortSignal; ifAvailable?: boolean }, callback: (lock: unknown) => Promise<unknown>) {
      if (options.ifAvailable && (held.has(name) || (queues.get(name)?.length ?? 0) > 0)) {
        return callback(null);
      }
      if (options.ifAvailable && late.on) {
        // Granted, but later than asked (the page was busy): the test says when.
        return new Promise<unknown>((resolve, reject) => {
          late.waiting.push(() => {
            held.add(name);
            void callback({ name }).then(resolve, reject).finally(() => {
              held.delete(name);
              grant(name);
            });
          });
        });
      }
      return new Promise<unknown>((resolve, reject) => {
        const entry = {
          signal: options.signal,
          run: () => {
            void callback({ name }).then(resolve, reject).finally(() => {
              held.delete(name);
              grant(name);
            });
          },
        };
        options.signal?.addEventListener("abort", () => {
          const queue = queues.get(name) ?? [];
          const at = queue.indexOf(entry);
          if (at >= 0) {
            queue.splice(at, 1);
            reject(new Error("AbortError"));
          }
        });
        queues.set(name, [...(queues.get(name) ?? []), entry]);
        queueMicrotask(() => grant(name));
      });
    },
  };
  const refusing = {
    request: () => Promise.reject(new Error("SecurityError: Access to the Locks API is denied in this context.")),
  };
  type Ch = { name: string; onmessage: ((event: { data: unknown }) => void) | null; open: boolean; tab: Tab };
  const channels: Ch[] = [];
  const sources: FakeSource[] = [];
  const tab =(withLocks = true, opts: TabOptions = {}): SharedEventSourceEnv => {
    const me = opts.tab ?? { frozen: false, held: [] };
    return {
      locks: withLocks ? (opts.refuseLocks ? refusing : locks) : null,
      clock: clockFor(me),
      channel: withLocks
        ? (name) => {
            if (opts.channelThrows) throw new Error("SecurityError: BroadcastChannel in an opaque origin");
            const ch: Ch = { name, onmessage: null, open: true, tab: me };
            channels.push(ch);
            return {
              get onmessage() { return ch.onmessage; },
              set onmessage(fn) { ch.onmessage = fn; },
              postMessage(message: unknown) {
                const copy = JSON.parse(JSON.stringify(message));
                for (const other of channels) {
                  if (other === ch || !other.open || other.name !== name) continue;
                  const deliver = () => other.open && other.onmessage?.({ data: copy });
                  if (other.tab.frozen) other.tab.held.push(deliver);
                  else queueMicrotask(deliver);
                }
              },
              close() { ch.open = false; },
            };
          }
        : null,
      open: (url) => {
        const source = new FakeSource(url, me);
        sources.push(source);
        return source;
      },
    };
  };
  const live = () => sources.filter((source) => !source.closed);
  /** Wake a frozen tab: what queued while it slept runs in order, one task at a time. */
  const thaw = async (t: Tab) => {
    t.frozen = false;
    for (const deliver of t.held.splice(0)) {
      deliver();
      await flush();
    }
    await flush();
  };
  return { tab, sources, live, advance, thaw, late, grantLate };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function listen(source: SharedEventSource): string[] {
  const got: string[] = [];
  source.onmessage = (event) => got.push(String(event.data));
  return got;
}

describe("SharedEventSource (#4218)", () => {
  test("two tabs of one stream hold one connection, and both get every frame", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const gotA = listen(a);
    const gotB = listen(b);
    await flush();
    await flush();

    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit('{"type":"add"}');
    await flush();
    expect(gotA).toEqual(['{"type":"add"}']);
    expect(gotB).toEqual(['{"type":"add"}']);
  });

  test("named events reach a tab that only listens", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/live/events", o.tab());
    const b = new SharedEventSource("/api/live/events", o.tab());
    const gotA: string[] = [];
    const gotB: string[] = [];
    a.addEventListener("record", (event) => gotA.push(String(event.data)));
    b.addEventListener("record", (event) => gotB.push(String(event.data)));
    await flush();
    await flush();

    o.live()[0]!.emit("r1", "record");
    await flush();
    expect(gotA).toEqual(["r1"]);
    expect(gotB).toEqual(["r1"]);
  });

  test("a tab that opens later gets the stream's first frames (its snapshot)", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/agents/jobs/stream", o.tab());
    const gotA = listen(a);
    await flush();
    o.live()[0]!.emit("snapshot-1");

    const b = new SharedEventSource("/api/agents/jobs/stream", o.tab());
    const gotB = listen(b);
    await flush();
    await flush();

    // The leader connected again, so the server sends its snapshot to both.
    expect(o.live()).toHaveLength(1);
    expect(o.sources).toHaveLength(2);
    o.live()[0]!.emit("snapshot-2");
    await flush();
    expect(gotA).toEqual(["snapshot-1", "snapshot-2"]);
    expect(gotB).toEqual(["snapshot-2"]);
  });

  test("a subscriber that reads nothing (the client lease) does not reconnect the leader", async () => {
    const o = origin();
    new SharedEventSource("/api/annotate/client-lease", o.tab());
    await flush();
    new SharedEventSource("/api/annotate/client-lease", o.tab());
    await flush();
    await flush();

    expect(o.sources).toHaveLength(1);
    expect(o.live()).toHaveLength(1);
  });

  test("when the leading tab closes, the next tab opens the stream and keeps getting frames", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/reference/files/stream?dirPath=a", o.tab());
    const b = new SharedEventSource("/api/reference/files/stream?dirPath=a", o.tab());
    const gotA = listen(a);
    const gotB = listen(b);
    await flush();
    await flush();
    const first = o.live()[0]!;

    a.close();
    await flush();
    expect(first.closed).toBe(true);
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("ready");
    await flush();
    expect(gotB).toEqual(["ready"]);
    expect(gotA).toEqual([]);
  });

  test("an error on the leader's stream reaches every tab", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    let errorsA = 0;
    let errorsB = 0;
    a.onerror = () => errorsA++;
    b.onerror = () => errorsB++;
    await flush();
    o.live()[0]!.fail();
    await flush();
    expect(errorsA).toBe(1);
    expect(errorsB).toBe(1);
  });

  test("different stream URLs do not share", async () => {
    const o = origin();
    new SharedEventSource("/api/reference/files/stream?dirPath=a", o.tab());
    new SharedEventSource("/api/reference/files/stream?dirPath=b", o.tab());
    await flush();
    expect(o.live().map((source) => source.url).sort()).toEqual([
      "/api/reference/files/stream?dirPath=a",
      "/api/reference/files/stream?dirPath=b",
    ]);
  });

  test("without Web Locks each tab opens its own stream, as before", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(false));
    new SharedEventSource("/api/external-annotations/stream", o.tab(false));
    const gotA = listen(a);
    await flush();
    expect(o.live()).toHaveLength(2);
    o.live()[0]!.emit("x");
    expect(gotA).toEqual(["x"]);
  });

  test("a refused lock request opens the tab's own stream, so frames and errors still arrive", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/annotate/client-lease", o.tab(true, { refuseLocks: true }));
    const gotA = listen(a);
    let errors = 0;
    a.onerror = () => errors++;
    await flush();

    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("x");
    o.live()[0]!.fail();
    expect(gotA).toEqual(["x"]);
    expect(errors).toBe(1);
    a.close();
    expect(o.live()).toHaveLength(0);
  });

  test("a channel the page may not make opens the tab's own stream", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { channelThrows: true }));
    const gotA = listen(a);
    await flush();

    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("x");
    expect(gotA).toEqual(["x"]);
  });

  test("a hidden leader that answers keeps the one connection", async () => {
    const o = origin();
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    listen(a);
    listen(b);
    await flush();
    await flush();

    await o.advance(120_000);
    expect(o.live()).toHaveLength(1);
  });

  test("a frozen leader: one follower stands in, relays to the others, and steps down when the leader wakes", async () => {
    const o = origin();
    const frozen: Tab = { frozen: false, held: [] };
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { tab: frozen }));
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const c = new SharedEventSource("/api/external-annotations/stream", o.tab());
    listen(a);
    const gotB = listen(b);
    const gotC = listen(c);
    await flush();
    await flush();
    const leaderStream = o.live()[0]!;
    expect(o.live()).toHaveLength(1);

    frozen.frozen = true;
    await o.advance(10_000);
    expect(o.live()).toHaveLength(1);
    await o.advance(15_000);
    // One stand-in stream, never one per follower; the frozen tab's stays open.
    expect(o.live()).toHaveLength(2);
    const standIn = o.live().find((source) => source !== leaderStream)!;
    standIn.emit("while-frozen");
    await flush();
    expect(gotB).toEqual(["while-frozen"]);
    expect(gotC).toEqual(["while-frozen"]);
    await o.advance(60_000);
    expect(o.live()).toHaveLength(2);

    await o.thaw(frozen);
    await flush();
    // The leader answered the queued pings: the stand-in closed, and the
    // leader connected again for everyone's first frames.
    expect(standIn.closed).toBe(true);
    expect(leaderStream.closed).toBe(true);
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("after-wake");
    await flush();
    expect(gotB).toEqual(["while-frozen", "after-wake"]);
    expect(gotC).toEqual(["while-frozen", "after-wake"]);
  });

  test("a woken leader's queued frames are not applied a second time", async () => {
    const o = origin();
    const frozen: Tab = { frozen: false, held: [] };
    const a = new SharedEventSource("/api/agents/jobs/stream", o.tab(true, { tab: frozen }));
    const b = new SharedEventSource("/api/agents/jobs/stream", o.tab());
    const c = new SharedEventSource("/api/agents/jobs/stream", o.tab());
    listen(a);
    const gotB = listen(b);
    const gotC = listen(c);
    await flush();
    await flush();
    const leaderStream = o.live()[0]!;

    frozen.frozen = true;
    // The server goes on sending; the frozen tab's frame waits in its queue.
    leaderStream.emit("log-1");
    await o.advance(25_000);
    const standIn = o.live().find((source) => source !== leaderStream)!;
    // The stand-in's own connection brings the same event.
    standIn.emit("log-1");
    await flush();
    expect(gotB).toEqual(["log-1"]);
    expect(gotC).toEqual(["log-1"]);

    await o.thaw(frozen);
    await flush();
    expect(gotB).toEqual(["log-1"]);
    expect(gotC).toEqual(["log-1"]);
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("log-2");
    await flush();
    expect(gotB).toEqual(["log-1", "log-2"]);
    expect(gotC).toEqual(["log-1", "log-2"]);
  });

  test("a stand-in suspended too: after 30 s with the role refused, a tab opens its own stream and relays it to no one", async () => {
    const o = origin();
    const leaderTab: Tab = { frozen: false, held: [] };
    const standInTab: Tab = { frozen: false, held: [] };
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { tab: leaderTab }));
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { tab: standInTab }));
    listen(a);
    listen(b);
    await flush();
    await flush();
    leaderTab.frozen = true;
    await o.advance(25_000);
    expect(o.live()).toHaveLength(2);

    // b stands in and is suspended in turn; c opens now and hears no one.
    standInTab.frozen = true;
    const c = new SharedEventSource("/api/external-annotations/stream", o.tab());
    const gotC = listen(c);
    await flush();
    await o.advance(20_000);
    expect(o.live()).toHaveLength(2);
    await o.advance(20_000);
    expect(o.live()).toHaveLength(3);
    const own = o.live()[2]!;
    own.emit("x");
    await flush();
    expect(gotC).toEqual(["x"]);

    // The leader wakes: c drops its own stream and follows again, each frame once.
    await o.thaw(leaderTab);
    await flush();
    expect(own.closed).toBe(true);
    await o.thaw(standInTab);
    await flush();
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("y");
    await flush();
    expect(gotC).toEqual(["x", "y"]);
  });

  test("a stand-in role granted after the leader answered is let go at once", async () => {
    const o = origin();
    const frozen: Tab = { frozen: false, held: [] };
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { tab: frozen }));
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    listen(a);
    const gotB = listen(b);
    await flush();
    await flush();
    o.late.on = true;
    frozen.frozen = true;
    await o.advance(25_000);
    expect(o.late.waiting).toHaveLength(1);

    await o.thaw(frozen);
    await o.grantLate();
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("x");
    await flush();
    expect(gotB).toEqual(["x"]);
  });

  test("a stand-in that becomes the leader keeps one connection", async () => {
    const o = origin();
    const frozen: Tab = { frozen: false, held: [] };
    const a = new SharedEventSource("/api/external-annotations/stream", o.tab(true, { tab: frozen }));
    const b = new SharedEventSource("/api/external-annotations/stream", o.tab());
    listen(a);
    const gotB = listen(b);
    await flush();
    await flush();
    frozen.frozen = true;
    await o.advance(25_000);
    expect(o.live()).toHaveLength(2);

    // The browser discards the frozen tab: its lock and stream go.
    a.close();
    await flush();
    await flush();
    expect(o.live()).toHaveLength(1);
    o.live()[0]!.emit("x");
    await flush();
    expect(gotB).toEqual(["x"]);
  });
});
