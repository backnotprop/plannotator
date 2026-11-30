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
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.named.set(type, [...(this.named.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
  emit(data: string, type = "message"): void {
    if (this.closed) throw new Error("frame on a closed source");
    const event = { type, data, lastEventId: "" } as MessageEvent;
    if (type === "message") this.onmessage?.(event);
    for (const listener of this.named.get(type) ?? []) listener(event);
  }
  fail(): void {
    this.onerror?.({ type: "error" } as Event);
  }
}

/** One origin: a lock manager, a channel hub and the server's connections, shared by its tabs. */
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
  const locks = {
    request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<unknown>) {
      return new Promise<unknown>((resolve, reject) => {
        const entry = {
          signal: options.signal,
          run: () => {
            void callback().then(resolve, reject).finally(() => {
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
  type Ch = { name: string; onmessage: ((event: { data: unknown }) => void) | null; open: boolean };
  const channels: Ch[] = [];
  const sources: FakeSource[] = [];
  const tab = (withLocks = true): SharedEventSourceEnv => ({
    locks: withLocks ? locks : null,
    channel: withLocks
      ? (name) => {
          const me: Ch = { name, onmessage: null, open: true };
          channels.push(me);
          return {
            get onmessage() { return me.onmessage; },
            set onmessage(fn) { me.onmessage = fn; },
            postMessage(message: unknown) {
              const copy = JSON.parse(JSON.stringify(message));
              for (const other of channels) {
                if (other !== me && other.open && other.name === name) queueMicrotask(() => other.open && other.onmessage?.({ data: copy }));
              }
            },
            close() { me.open = false; },
          };
        }
      : null,
    open: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
  });
  const live = () => sources.filter((source) => !source.closed);
  return { tab, sources, live };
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
});
