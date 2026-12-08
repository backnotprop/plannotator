/**
 * Super Threads global pacer & burst coalescer.
 *
 * Hard performance firewall protecting `InboxStore`, SSE, linked machines, and phone sync:
 * - At most ONE surfaced `InboxStore` write every `minIntervalMs` (default 2,000ms) across ALL Super Threads.
 * - Repeated arrivals for the same `(super_thread_id, external_key)` while queued coalesce into one item (`count++`).
 * - When a single Super Thread accumulates `>= burstDigestThreshold` (default 5) distinct items waiting behind
 *   the pacer, they collapse into ONE single digest emission instead of flooding the Inbox list.
 */
import type { InboxSuperIncomingEvent } from "@plannotator/core/inbox-super-types";

export interface PacedSingleEmission {
  kind: "single";
  super_thread_id: string;
  event: InboxSuperIncomingEvent;
  count: number;
}

export interface PacedDigestEmission {
  kind: "digest";
  super_thread_id: string;
  events: Array<{ event: InboxSuperIncomingEvent; count: number }>;
  total_count: number;
}

export type PacedSuperEmission = PacedSingleEmission | PacedDigestEmission;

export const DEFAULT_SUPER_PACE_MS = 2_000;
export const DEFAULT_SUPER_BURST_THRESHOLD = 5;

export function createSuperPacer(deps: {
  /** Called at most once per `minIntervalMs` across all Super Threads. */
  emit: (emission: PacedSuperEmission) => void;
  minIntervalMs?: number;
  burstDigestThreshold?: number;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const minIntervalMs = Math.max(0, deps.minIntervalMs ?? DEFAULT_SUPER_PACE_MS);
  const burstThreshold = Math.max(2, deps.burstDigestThreshold ?? DEFAULT_SUPER_BURST_THRESHOLD);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});

  // Per-Super-Thread pending events keyed by external_key, preserving FIFO order.
  const buckets = new Map<string, Map<string, { event: InboxSuperIncomingEvent; count: number }>>();
  const rrOrder: string[] = [];
  let lastEmitAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const pendingCount = (): number => {
    let total = 0;
    for (const map of buckets.values()) total += map.size;
    return total;
  };

  const popNext = (): PacedSuperEmission | null => {
    while (rrOrder.length > 0) {
      const superId = rrOrder.shift()!;
      const bucket = buckets.get(superId);
      if (!bucket || bucket.size === 0) {
        buckets.delete(superId);
        continue;
      }
      // Burst collapse: too many distinct items queued for one Super Thread -> emit 1 digest.
      if (bucket.size >= burstThreshold) {
        const events = [...bucket.values()];
        const total_count = events.reduce((sum, item) => sum + item.count, 0);
        buckets.delete(superId);
        return { kind: "digest", super_thread_id: superId, events, total_count };
      }
      const firstEntry = bucket.entries().next().value as [string, { event: InboxSuperIncomingEvent; count: number }];
      const [key, item] = firstEntry;
      bucket.delete(key);
      if (bucket.size === 0) buckets.delete(superId);
      else rrOrder.push(superId); // Round-robin fairness across Super Threads.
      return { kind: "single", super_thread_id: superId, event: item.event, count: item.count };
    }
    return null;
  };

  const schedule = () => {
    if (stopped || timer || rrOrder.length === 0) return;
    const wait = Math.max(0, lastEmitAt + minIntervalMs - now());
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, wait);
    if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref();
  };

  const tick = () => {
    if (stopped) return;
    const wait = lastEmitAt + minIntervalMs - now();
    if (wait > 0) {
      schedule();
      return;
    }
    const next = popNext();
    if (!next) return;
    lastEmitAt = now();
    try {
      deps.emit(next);
    } catch (error) {
      log(`Inbox super pacer emit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (rrOrder.length > 0) schedule();
  };

  return {
    /** Enqueue one incoming event. Returns true if coalesced into an already-queued key. */
    enqueue(superThreadId: string, event: InboxSuperIncomingEvent): boolean {
      if (stopped) return false;
      let bucket = buckets.get(superThreadId);
      if (!bucket) {
        bucket = new Map();
        buckets.set(superThreadId, bucket);
        rrOrder.push(superThreadId);
      }
      const existing = bucket.get(event.external_key);
      if (existing) {
        existing.event = event;
        existing.count += 1;
        schedule();
        return true;
      }
      bucket.set(event.external_key, { event, count: 1 });
      // Drain synchronously when the global pace window is already clear and no burst is building.
      if (now() - lastEmitAt >= minIntervalMs && bucket.size === 1 && rrOrder.length === 1) {
        tick();
      } else {
        schedule();
      }
      return false;
    },

    /** Enqueue a batch of events from a single poll tick so burst-to-digest sees the whole batch before emitting. */
    enqueueBatch(superThreadId: string, events: readonly InboxSuperIncomingEvent[]): number {
      if (stopped || events.length === 0) return 0;
      let bucket = buckets.get(superThreadId);
      if (!bucket) {
        bucket = new Map();
        buckets.set(superThreadId, bucket);
        rrOrder.push(superThreadId);
      }
      let coalesced = 0;
      for (const event of events) {
        const existing = bucket.get(event.external_key);
        if (existing) {
          existing.event = event;
          existing.count += 1;
          coalesced += 1;
        } else {
          bucket.set(event.external_key, { event, count: 1 });
        }
      }
      if (now() - lastEmitAt >= minIntervalMs) tick();
      else schedule();
      return coalesced;
    },

    /** Flush one pending emission immediately (for tests / explicit manual drain). */
    flushOne(): boolean {
      clearTimer();
      const next = popNext();
      if (!next) return false;
      lastEmitAt = now();
      deps.emit(next);
      if (rrOrder.length > 0) schedule();
      return true;
    },

    pendingCount,

    stop(): void {
      stopped = true;
      clearTimer();
      buckets.clear();
      rrOrder.length = 0;
    },
  };
}

export type InboxSuperPacer = ReturnType<typeof createSuperPacer>;
