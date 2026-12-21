/**
 * The records of the threads in use (messages, questions, annotations), held in memory by thread; any other thread's
 * records are read again from their latest lines (the record directory's places) the first time something asks for
 * one. The JSONL files stay the only source: evicting a thread costs a read, never a record.
 *
 * A thread is in one of three states, kept explicitly per thread:
 * - absent: never read, or evicted (no slot);
 * - loading: its lines are being read (`load`); asking for one of its records then is a bug and throws;
 * - resident: every record of the thread is in memory, and stays there until evicted.
 * The unit is the whole thread: a thread is never partly in memory, so a record missing from a resident thread does
 * not exist.
 *
 * Eviction takes the least recently used threads first, never a pinned one (`InboxThreadSource.pinned`: a thread with
 * unsent work), the one being read, or one holding a record its latest line does not give back (a repair made in
 * memory only, a line that only adds page actions to the lines before it). It runs when a
 * read goes over the limits, on `sweep` (idle threads, or all under memory pressure), and never while `hold` is on
 * (the start's replay, a deletion's re-read). Synchronous like the store: nothing is evicted in the middle of a store
 * call except by a read over the limits.
 */
import type { InboxAnnotationRecord, InboxMessage, InboxQuestionRecord } from "@plannotator/core/inbox-types";

export type InboxCachedKind = "message" | "question" | "annotation";
export type InboxThreadState = "absent" | "loading" | "resident";

export interface InboxThreadCacheLimits {
  /** Most threads resident at once. */
  maxThreads: number;
  /** Most bytes resident at once, as estimated (`ESTIMATE_PER_LINE_BYTE` times the records' line bytes). */
  maxBytes: number;
  /** A thread not used for this long goes at the next `sweep`. */
  idleMs: number;
}

/** 64 MB or 300 threads, whichever comes first; idle threads go after 10 minutes. */
export const INBOX_THREAD_CACHE_LIMITS: InboxThreadCacheLimits = { maxThreads: 300, maxBytes: 64 * 1024 * 1024, idleMs: 10 * 60_000 };

/**
 * Memory a record takes per byte of its JSON line, measured on generated data: a message held about 4 KB for a
 * 1.4 KB line (strings in two bytes per character, an object per value).
 */
export const ESTIMATE_PER_LINE_BYTE = 3;

/** The thread a record with no thread is kept under (a question whose message was never stored): never evicted. */
const NO_THREAD = "\0none";

export interface InboxThreadSource {
  /** The thread a record is in (null: kept with no thread); undefined when the store has no such record. */
  threadOf(kind: InboxCachedKind, id: string): string | null | undefined;
  /** Read every record of a thread from its latest line, each to `put` with its line's length. */
  read(threadId: string, put: (kind: InboxCachedKind, id: string, record: InboxCachedRecord, bytes: number) => void): void;
  /** A thread that must stay in memory now (unsent work). */
  pinned(threadId: string): boolean;
}

type InboxCachedRecord = InboxMessage | InboxQuestionRecord | InboxAnnotationRecord;

interface Slot {
  state: "loading" | "resident";
  /** Each record's kind and id (`kind\0id`) and estimated bytes. */
  records: Map<string, number>;
  bytes: number;
  usedAt: number;
  /** The records its lines do not give back as held: while any, the thread is never evicted. */
  unbacked: Set<string>;
}

/** One kind's records: a Map's reads, answered from the resident threads or by reading the record's thread. */
export class InboxRecordView<T extends InboxCachedRecord> {
  private readonly map = new Map<string, T>();

  constructor(
    private readonly cache: InboxThreadCache,
    readonly kind: InboxCachedKind,
  ) {}

  get(id: string): T | undefined {
    const hit = this.map.get(id);
    if (hit !== undefined || !this.cache.read(this.kind, id)) return hit;
    return this.map.get(id);
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  /** The records held now: the resident threads' only. */
  resident(): IterableIterator<T> {
    return this.map.values();
  }

  /** @internal The cache's own writes. */
  put(id: string, record: T): void {
    this.map.set(id, record);
  }

  /** @internal */
  drop(id: string): void {
    this.map.delete(id);
  }

  /** @internal */
  clear(): void {
    this.map.clear();
  }

  /** @internal Whether it is held now, without reading anything. */
  holds(id: string): boolean {
    return this.map.has(id);
  }
}

export class InboxThreadCache {
  readonly messages = new InboxRecordView<InboxMessage>(this, "message");
  readonly questions = new InboxRecordView<InboxQuestionRecord>(this, "question");
  readonly annotations = new InboxRecordView<InboxAnnotationRecord>(this, "annotation");
  /** Resident and loading threads, least recently used first. */
  private readonly slots = new Map<string, Slot>();
  private bytes = 0;
  private holding = 0;
  /** Threads a store call is writing to now (`busy`): never evicted until it is done. */
  private readonly busyThreads = new Map<string, number>();
  /** Threads read from disk so far (`stats`). */
  private reads = 0;
  private evictions = 0;

  constructor(
    private readonly source: InboxThreadSource,
    readonly limits: InboxThreadCacheLimits = INBOX_THREAD_CACHE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  state(threadId: string | null): InboxThreadState {
    return this.slots.get(threadId ?? NO_THREAD)?.state ?? "absent";
  }

  /** No eviction until the matching `release` (the start's replay: every thread it writes stays until it ends). */
  hold(): void {
    this.holding++;
  }

  release(): void {
    this.holding = Math.max(0, this.holding - 1);
    if (this.holding === 0) this.trim(null);
  }

  /** The thread is about to take a write, or a reader is about to read it whole: resident from here, used now. */
  use(threadId: string | null): void {
    const key = threadId ?? NO_THREAD;
    const slot = this.slots.get(key);
    if (slot?.state === "loading") throw new Error(`Inbox thread ${key} used while it is being read.`);
    if (slot) {
      // While held (the replay) nothing is evicted, so the order and the time need no upkeep.
      if (this.holding > 0) return;
      this.slots.delete(key);
      this.slots.set(key, slot);
      slot.usedAt = this.now();
      return;
    }
    this.load(key);
    this.trim(key);
  }

  /** A store call writes to this thread from now (`on`) until it is done: nothing it reads meanwhile evicts it. */
  busy(threadId: string | null, on: boolean): void {
    const key = threadId ?? NO_THREAD;
    const count = (this.busyThreads.get(key) ?? 0) + (on ? 1 : -1);
    if (count > 0) this.busyThreads.set(key, count);
    else this.busyThreads.delete(key);
  }

  /**
   * A record a line just put (the thread `use`d first). `bytes`: its line's length; null when the line does not give
   * the record back as held (it only adds page actions to the lines before it, or there is no file).
   */
  set(kind: InboxCachedKind, threadId: string | null, id: string, record: InboxCachedRecord, bytes: number | null): void {
    const key = threadId ?? NO_THREAD;
    const slot = this.slots.get(key);
    if (!slot || slot.state !== "resident") throw new Error(`Inbox thread ${key} written while not in memory.`);
    this.place(slot, kind, id, record, (bytes ?? 0) * ESTIMATE_PER_LINE_BYTE);
    if (bytes === null) slot.unbacked.add(`${kind}\0${id}`);
    else slot.unbacked.delete(`${kind}\0${id}`);
  }

  /**
   * A record put back in memory with no line (a repair at start, a write that failed): the thread stays in memory as
   * long as the store runs, or until a line replaces the record, so it reads exactly as it did.
   */
  restore(kind: InboxCachedKind, threadId: string | null, id: string, record: InboxCachedRecord): void {
    this.use(threadId);
    const slot = this.slots.get(threadId ?? NO_THREAD)!;
    this.place(slot, kind, id, record, slot.records.get(`${kind}\0${id}`) ?? 0);
    slot.unbacked.add(`${kind}\0${id}`);
  }

  /** @internal A view's miss: read the record's thread. False when the store has no such record, or it is not in its thread. */
  read(kind: InboxCachedKind, id: string): boolean {
    const threadId = this.source.threadOf(kind, id);
    if (threadId === undefined) return false;
    const key = threadId ?? NO_THREAD;
    const slot = this.slots.get(key);
    if (slot?.state === "loading") throw new Error(`Inbox ${kind} ${id} asked for while its thread is being read.`);
    if (slot) return false;
    this.load(key);
    this.trim(key);
    return this.viewOf(kind).holds(id);
  }

  /** Evict idle threads (`idleMs`), or every one that may go (`pressure`: memory is short). */
  sweep(options: { pressure?: boolean } = {}): number {
    if (this.holding > 0) return 0;
    const before = this.evictions;
    const idleBefore = this.now() - this.limits.idleMs;
    for (const [key, slot] of [...this.slots]) if (options.pressure || slot.usedAt <= idleBefore) this.evict(key, slot);
    return this.evictions - before;
  }

  /** Evict every thread that may go: tests use it after each step, so every read after it is read back from disk. */
  evictAll(): void {
    if (this.holding > 0) return;
    for (const [key, slot] of [...this.slots]) this.evict(key, slot);
  }

  clear(): void {
    this.slots.clear();
    this.busyThreads.clear();
    this.bytes = 0;
    this.messages.clear();
    this.questions.clear();
    this.annotations.clear();
  }

  stats(): { threads: number; bytes: number; reads: number; evictions: number } {
    return { threads: this.slots.size, bytes: this.bytes, reads: this.reads, evictions: this.evictions };
  }

  private viewOf(kind: InboxCachedKind): InboxRecordView<InboxCachedRecord> {
    return (kind === "message" ? this.messages : kind === "question" ? this.questions : this.annotations) as InboxRecordView<InboxCachedRecord>;
  }

  private place(slot: Slot, kind: InboxCachedKind, id: string, record: InboxCachedRecord, bytes: number): void {
    const key = `${kind}\0${id}`;
    const was = slot.records.get(key) ?? 0;
    slot.records.set(key, bytes);
    slot.bytes += bytes - was;
    this.bytes += bytes - was;
    this.viewOf(kind).put(id, record);
  }

  private load(key: string): void {
    const slot: Slot = { state: "loading", records: new Map(), bytes: 0, usedAt: this.now(), unbacked: new Set() };
    this.slots.set(key, slot);
    if (key !== NO_THREAD) {
      try {
        this.source.read(key, (kind, id, record, bytes) => this.place(slot, kind, id, record, bytes * ESTIMATE_PER_LINE_BYTE));
      } catch (error) {
        this.evict(key, slot, true);
        throw error;
      }
      this.reads++;
    }
    slot.state = "resident";
  }

  /** Back under the limits, least recently used first; `keep`: the thread just read or written. */
  private trim(keep: string | null): void {
    if (this.holding > 0) return;
    if (this.slots.size <= this.limits.maxThreads && this.bytes <= this.limits.maxBytes) return;
    for (const [key, slot] of [...this.slots]) {
      if (this.slots.size <= this.limits.maxThreads && this.bytes <= this.limits.maxBytes) return;
      if (key !== keep) this.evict(key, slot);
    }
  }

  private evict(key: string, slot: Slot, force = false): void {
    if (!force && (slot.unbacked.size > 0 || key === NO_THREAD || slot.state === "loading" || this.busyThreads.has(key) || this.source.pinned(key))) return;
    for (const record of slot.records.keys()) {
      const at = record.indexOf("\0");
      this.viewOf(record.slice(0, at) as InboxCachedKind).drop(record.slice(at + 1));
    }
    this.bytes -= slot.bytes;
    this.slots.delete(key);
    if (!force) this.evictions++;
  }
}
