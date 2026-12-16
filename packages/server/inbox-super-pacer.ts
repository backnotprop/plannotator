/**
 * Super Threads global pacer & burst coalescer.
 *
 * Hard performance firewall protecting `InboxStore`, SSE, linked machines, and phone sync:
 * - Global cap: at most ONE surfaced `InboxStore` write every `minIntervalMs` (default 2,000ms) across ALL Super Threads.
 * - Per-thread gap: at most ONE surfaced write every `perThreadGapMs` (default 10,000ms) for any single Super Thread,
 *   so 4 items don't spawn 4 rows 2 seconds apart.
 * - Repeated arrivals for the same `(super_thread_id, external_key)` while queued coalesce into one item (`count++`).
 * - When a single Super Thread accumulates `>= burstDigestThreshold` (default 5) distinct items waiting behind
 *   the pacer, they collapse into ONE single digest emission instead of flooding the Inbox list.
 * - Calls `onPendingChange(superThreadId, entries)` whenever a bucket changes so pending items persist safely across restarts.
 */
import type { InboxSuperIncomingEvent } from "@plannotator/core/inbox-types";
import type { InboxSuperPendingEntry } from "./inbox-super-ledger";

export interface PacedSingleEmission {
  kind: "single";
  super_thread_id: string;
  event: InboxSuperIncomingEvent;
  count: number;
  fallback_reason?: string;
}

export interface PacedDigestEmission {
  kind: "digest";
  super_thread_id: string;
  events: Array<{ event: InboxSuperIncomingEvent; count: number }>;
  total_count: number;
}

export type PacedSuperEmission = PacedSingleEmission | PacedDigestEmission;

export const DEFAULT_SUPER_PACE_MS = 2_000;
export const DEFAULT_SUPER_PER_THREAD_GAP_MS = 10_000;
export const DEFAULT_SUPER_BURST_THRESHOLD = 5;

export function createSuperPacer(deps: {
  /** Called at most once per `minIntervalMs` globally and `perThreadGapMs` per Super Thread. */
  emit: (emission: PacedSuperEmission) => void;
  /** Optional live gate checked BEFORE popping from the queue (e.g. if config.json turned the switch off by hand). */
  canEmit?: () => boolean;
  /** Called whenever a Super Thread's queued items change so the ledger can persist them across restarts. */
  onPendingChange?: (superThreadId: string, entries: readonly InboxSuperPendingEntry[]) => void;
  minIntervalMs?: number;
  perThreadGapMs?: number;
  burstDigestThreshold?: number;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const minIntervalMs = Math.max(0, deps.minIntervalMs ?? DEFAULT_SUPER_PACE_MS);
  const perThreadGapMs = Math.max(0, deps.perThreadGapMs ?? DEFAULT_SUPER_PER_THREAD_GAP_MS);
  const burstThreshold = Math.max(2, deps.burstDigestThreshold ?? DEFAULT_SUPER_BURST_THRESHOLD);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});

  const buckets = new Map<string, Map<string, InboxSuperPendingEntry>>();
  const rrOrder: string[] = [];
  const lastThreadEmitAt = new Map<string, number>();
  let lastGlobalEmitAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const notifyPending = (superThreadId: string) => {
    if (!deps.onPendingChange) return;
    const bucket = buckets.get(superThreadId);
    deps.onPendingChange(superThreadId, bucket ? [...bucket.values()] : []);
  };

  const pendingCount = (): number => {
    let total = 0;
    for (const map of buckets.values()) total += map.size;
    return total;
  };

  const threadReadyAt = (superThreadId: string): number => {
    const last = lastThreadEmitAt.get(superThreadId);
    return last === undefined ? -Infinity : last + perThreadGapMs;
  };

  const earliestWaitMs = (currentNow: number): number | null => {
    let earliest = Infinity;
    const globalAt = lastGlobalEmitAt + minIntervalMs;
    for (const superId of rrOrder) {
      const bucket = buckets.get(superId);
      if (!bucket || bucket.size === 0) continue;
      const ready = Math.max(globalAt, threadReadyAt(superId));
      if (ready < earliest) earliest = ready;
    }
    if (!Number.isFinite(earliest)) return null;
    return Math.max(0, earliest - currentNow);
  };

  const popNextReady = (currentNow: number, force = false): PacedSuperEmission | null => {
    const globalReady = force || currentNow >= lastGlobalEmitAt + minIntervalMs;
    if (!globalReady) return null;

    for (let i = 0; i < rrOrder.length; i++) {
      const superId = rrOrder[i]!;
      const bucket = buckets.get(superId);
      if (!bucket || bucket.size === 0) {
        buckets.delete(superId);
        rrOrder.splice(i, 1);
        i -= 1;
        continue;
      }
      if (!force && currentNow < threadReadyAt(superId)) continue;

      rrOrder.splice(i, 1);
      if (bucket.size >= burstThreshold) {
        const events = [...bucket.values()];
        const total_count = events.reduce((sum, item) => sum + item.count, 0);
        buckets.delete(superId);
        return { kind: "digest", super_thread_id: superId, events, total_count };
      }
      const firstEntry = bucket.entries().next().value as [string, InboxSuperPendingEntry];
      const [key, item] = firstEntry;
      bucket.delete(key);
      if (bucket.size === 0) buckets.delete(superId);
      else rrOrder.push(superId);
      return {
        kind: "single",
        super_thread_id: superId,
        event: item.event,
        count: item.count,
        ...(item.fallback_reason ? { fallback_reason: item.fallback_reason } : {}),
      };
    }
    return null;
  };

  const schedule = () => {
    if (stopped || timer || rrOrder.length === 0) return;
    const wait = earliestWaitMs(now());
    if (wait === null) return;
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, wait);
    if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref();
  };

  const tick = () => {
    if (stopped) return;
    if (deps.canEmit && !deps.canEmit()) {
      // Keep a periodic re-check armed so hand-editing config.json off then back on still drains waiting items.
      if (!timer && rrOrder.length > 0) {
        timer = setTimeout(() => {
          timer = null;
          tick();
        }, Math.max(minIntervalMs, 5_000));
        if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref();
      }
      return;
    }
    const currentNow = now();
    const next = popNextReady(currentNow, false);
    if (!next) {
      schedule();
      return;
    }
    lastGlobalEmitAt = currentNow;
    lastThreadEmitAt.set(next.super_thread_id, currentNow);
    try {
      deps.emit(next);
      notifyPending(next.super_thread_id);
    } catch (error) {
      log(`Inbox super pacer emit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (rrOrder.length > 0) schedule();
  };

  return {
    /** True when `(superThreadId, externalKey)` is already waiting in memory (optionally with the same version). */
    hasPending(superThreadId: string, externalKey: string, version?: string): boolean {
      const existing = buckets.get(superThreadId)?.get(externalKey);
      if (!existing) return false;
      if (version === undefined) return true;
      return (existing.event.version ?? existing.event.occurred_at) === version;
    },

    enqueue(superThreadId: string, event: InboxSuperIncomingEvent, count = 1): boolean {
      if (stopped) return false;
      let bucket = buckets.get(superThreadId);
      if (!bucket) {
        bucket = new Map();
        buckets.set(superThreadId, bucket);
        rrOrder.push(superThreadId);
      }
      const existing = bucket.get(event.external_key);
      if (existing) {
        const sameVersion = (existing.event.version ?? existing.event.occurred_at) === (event.version ?? event.occurred_at);
        if (!sameVersion) {
          existing.event = event;
          existing.count += count;
          notifyPending(superThreadId);
        }
        schedule();
        return true;
      }
      bucket.set(event.external_key, { event, count });
      notifyPending(superThreadId);
      const currentNow = now();
      if (
        bucket.size === 1 &&
        rrOrder.length === 1 &&
        currentNow >= lastGlobalEmitAt + minIntervalMs &&
        currentNow >= threadReadyAt(superThreadId)
      ) {
        tick();
      } else {
        schedule();
      }
      return false;
    },

    enqueueBatch(superThreadId: string, entries: readonly InboxSuperPendingEntry[]): number {
      if (stopped || entries.length === 0) return 0;
      let bucket = buckets.get(superThreadId);
      if (!bucket) {
        bucket = new Map();
        buckets.set(superThreadId, bucket);
        rrOrder.push(superThreadId);
      }
      let coalesced = 0;
      let mutated = false;
      for (const { event, count, fallback_reason } of entries) {
        const existing = bucket.get(event.external_key);
        if (existing) {
          const sameVersion = (existing.event.version ?? existing.event.occurred_at) === (event.version ?? event.occurred_at);
          if (!sameVersion) {
            existing.event = event;
            existing.count += count;
            if (fallback_reason) existing.fallback_reason = fallback_reason;
            mutated = true;
          }
          coalesced += 1;
        } else {
          bucket.set(event.external_key, { event, count, ...(fallback_reason ? { fallback_reason } : {}) });
          mutated = true;
        }
      }
      if (mutated) notifyPending(superThreadId);
      const currentNow = now();
      if (currentNow >= lastGlobalEmitAt + minIntervalMs && currentNow >= threadReadyAt(superThreadId)) {
        tick();
      } else {
        schedule();
      }
      return coalesced;
    },

    /** Advance clock-respecting flush (returns true if a ready emission drained). */
    tickNow(): boolean {
      clearTimer();
      const before = lastGlobalEmitAt;
      tick();
      return lastGlobalEmitAt !== before;
    },

    /** Force-flush one pending emission immediately (for tests). */
    flushOne(): boolean {
      clearTimer();
      if (deps.canEmit && !deps.canEmit()) return false;
      const currentNow = now();
      const next = popNextReady(currentNow, true);
      if (!next) return false;
      lastGlobalEmitAt = currentNow;
      lastThreadEmitAt.set(next.super_thread_id, currentNow);
      deps.emit(next);
      notifyPending(next.super_thread_id);
      if (rrOrder.length > 0) schedule();
      return true;
    },

    pendingCount,

    /** Pause draining (e.g. switch turned off) while leaving durable pending items intact on disk. */
    pause(): void {
      clearTimer();
      buckets.clear();
      rrOrder.length = 0;
    },

    /** Drop one deleted Super Thread from memory without touching disk. */
    drop(superThreadId: string): void {
      buckets.delete(superThreadId);
      const idx = rrOrder.indexOf(superThreadId);
      if (idx >= 0) rrOrder.splice(idx, 1);
      lastThreadEmitAt.delete(superThreadId);
    },

    stop(): void {
      stopped = true;
      clearTimer();
      buckets.clear();
      rrOrder.length = 0;
    },
  };
}

export type InboxSuperPacer = ReturnType<typeof createSuperPacer>;
