/**
 * The messages and question records of the threads in use, held in memory by thread; any other thread's are read
 * again from their latest lines (the record directory's places) the first time something asks for one. The JSONL files
 * stay the only source: evicting a thread costs a read, never a record.
 *
 * A thread is in one of three states, kept explicitly per thread:
 * - absent: never read, or evicted (no slot);
 * - loading: its lines are being read (`load`); asking for one of its messages then is a bug and throws;
 * - resident: every message and question of the thread is in memory, and stays there until evicted.
 * The unit is the whole thread: a thread is never partly in memory, so a record missing from a resident thread does
 * not exist.
 *
 * Eviction takes the least recently used threads first, never a pinned one (`InboxThreadSource.pinned`: unsent work),
 * one a store call is writing to (`busy`), or one holding a record its latest line does not give back (a line that
 * only adds page actions to the lines before it, a question put back in memory only, a log with no files). It runs when a read goes over the limits, on
 * `sweep` (idle threads, or all under memory pressure), and never while a leaving thread's summary is worked out
 * (`leaving`). The start's replay holds nothing: a thread leaves as at any time, and a later line reads it back.
 * Synchronous like the store.
 */
import type { InboxMessage, InboxQuestionRecord } from "@plannotator/core/inbox-types";

export type InboxThreadState = "absent" | "loading" | "resident";

export interface InboxThreadCacheLimits {
  /** Most threads resident at once. */
  maxThreads: number;
  /** Most bytes resident at once, as estimated (`ESTIMATE_PER_LINE_BYTE` times the messages' line bytes). */
  maxBytes: number;
  /** A thread not used for this long goes at the next `sweep`. */
  idleMs: number;
}

/**
 * 512 MB or 5,000 threads, whichever comes first; idle threads go after 12 hours, or at once when memory is short
 * (`sweep`'s `pressure`). The limits must hold every thread
 * a timer or a list passes over: one that does not fit is read from disk again on every pass, on the server's only thread.
 */
export const INBOX_THREAD_CACHE_LIMITS: InboxThreadCacheLimits = { maxThreads: 5_000, maxBytes: 512 * 1024 * 1024, idleMs: 12 * 60 * 60_000 };

/**
 * Memory a message takes per byte of its JSON line, measured on generated data: a message held about 4 KB for a
 * 1.4 KB line (strings in two bytes per character, an object per value).
 */
export const ESTIMATE_PER_LINE_BYTE = 3;

export type InboxCachedKind = "message" | "question";

interface InboxCachedRecords {
  message: InboxMessage;
  question: InboxQuestionRecord;
}

export type InboxCachedPut = <K extends InboxCachedKind>(kind: K, id: string, record: InboxCachedRecords[K], bytes: number) => void;

export interface InboxThreadSource {
  /** The thread a record is in; undefined when the store has no such record, null when it is in no thread. */
  threadOf(kind: InboxCachedKind, id: string): string | null | undefined;
  /** Read every message and question of a thread from its latest line, each to `put` with its line's length. */
  read(threadId: string, put: InboxCachedPut): void;
  /** A thread that must stay in memory now (unsent work). */
  pinned(threadId: string): boolean;
  /** The thread is about to leave memory: what is kept of it (its summary) is worked out now, while its messages are here. */
  leaving?(threadId: string): void;
}

interface Slot {
  threadId: string;
  state: "loading" | "resident";
  /** Each record's id and estimated bytes, by kind. */
  records: { message: Map<string, number>; question: Map<string, number> };
  bytes: number;
  usedAt: number;
  /** The records its lines do not give back as held (`kind:id`): while any, the thread is never evicted. */
  unbacked: Set<string>;
}

/** One kind of record as a Map's reads: answered from the resident threads, or by reading the record's thread. */
export class InboxRecordView<T = InboxMessage> {
  private readonly map = new Map<string, T>();
  private readonly owners = new Map<string, Slot>();

  constructor(
    private readonly cache: InboxThreadCache,
    private readonly kind: InboxCachedKind = "message",
  ) {}

  get(id: string): T | undefined {
    const hit = this.map.get(id);
    if (hit !== undefined) {
      this.cache.touch(this.owners.get(id)!);
      return hit;
    }
    if (!this.cache.read(this.kind, id)) return undefined;
    return this.map.get(id);
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  /** The record when it is held now, without reading anything or counting a use. */
  peek(id: string): T | undefined {
    return this.map.get(id);
  }

  /** The records held now: the resident threads' only. */
  resident(): IterableIterator<T> {
    return this.map.values();
  }

  /** @internal The cache's own writes. */
  put(id: string, record: T, slot: Slot): void {
    this.map.set(id, record);
    this.owners.set(id, slot);
  }

  /** @internal */
  drop(id: string): void {
    this.map.delete(id);
    this.owners.delete(id);
  }

  /** @internal */
  clear(): void {
    this.map.clear();
    this.owners.clear();
  }

  /** @internal Whether it is held now, without reading anything. */
  holds(id: string): boolean {
    return this.map.has(id);
  }
}

export class InboxThreadCache {
  readonly messages = new InboxRecordView<InboxMessage>(this, "message");
  readonly questions = new InboxRecordView<InboxQuestionRecord>(this, "question");
  /** Resident and loading threads, least recently used first. */
  private readonly slots = new Map<string, Slot>();
  /** The last slot in `slots`: a read of the thread used last moves nothing. */
  private newest: Slot | null = null;
  private bytes = 0;
  private holding = 0;
  private replay = false;
  /** Threads a store call is writing to now (`busy`): never evicted until it is done. */
  private readonly busyThreads = new Map<string, number>();
  /** Threads read from disk so far, and evicted (`stats`). */
  private reads = 0;
  private evictions = 0;

  constructor(
    private readonly source: InboxThreadSource,
    readonly limits: InboxThreadCacheLimits = INBOX_THREAD_CACHE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  /** The start's replay runs (`on`) until it ends: only `maxBytes` bounds it. */
  replaying(on: boolean): void {
    this.replay = on;
    if (!on) this.trim(null);
  }

  state(threadId: string): InboxThreadState {
    return this.slots.get(threadId)?.state ?? "absent";
  }

  /** The thread is about to take a write, or a reader is about to read it whole: resident from here, used now. */
  use(threadId: string): void {
    const slot = this.slots.get(threadId);
    if (slot?.state === "loading") throw new Error(`Inbox thread ${threadId} used while it is being read.`);
    if (slot) return this.touch(slot);
    this.load(threadId);
    this.trim(threadId);
  }

  /** @internal A read or write of a resident thread: it becomes the most recently used. */
  touch(slot: Slot): void {
    // While a leaving thread's summary is worked out nothing is evicted, so the order and the time need no upkeep.
    if (this.holding > 0 || slot.state !== "resident") return;
    if (this.newest !== slot) {
      this.slots.delete(slot.threadId);
      this.slots.set(slot.threadId, slot);
      this.newest = slot;
    }
    slot.usedAt = this.now();
  }

  /** A store call writes to this thread from now (`on`) until it is done: nothing it reads meanwhile evicts it. */
  busy(threadId: string, on: boolean): void {
    const count = (this.busyThreads.get(threadId) ?? 0) + (on ? 1 : -1);
    if (count > 0) this.busyThreads.set(threadId, count);
    else this.busyThreads.delete(threadId);
  }

  /**
   * A record a line just put (the thread `use`d first). `bytes`: its line's length; null when the line does not give
   * the record back as held (it only adds page actions to the lines before it, it was put back in memory only, or there
   * is no file).
   */
  set<K extends InboxCachedKind>(kind: K, threadId: string, id: string, record: InboxCachedRecords[K], bytes: number | null): void {
    const slot = this.slots.get(threadId);
    if (!slot || slot.state !== "resident") throw new Error(`Inbox thread ${threadId} written while not in memory.`);
    this.place(slot, kind, id, record, (bytes ?? 0) * ESTIMATE_PER_LINE_BYTE);
    if (bytes === null) slot.unbacked.add(`${kind}:${id}`);
    else slot.unbacked.delete(`${kind}:${id}`);
  }

  /** @internal A view's miss: read the record's thread. False when the store has no such record, or it is not in its thread. */
  read(kind: InboxCachedKind, id: string): boolean {
    if (typeof id !== "string") return false;
    const threadId = this.source.threadOf(kind, id);
    if (threadId == null) return false;
    const slot = this.slots.get(threadId);
    if (slot?.state === "loading") throw new Error(`Inbox ${kind} ${id} asked for while its thread is being read.`);
    if (slot) return false;
    this.load(threadId);
    this.trim(threadId);
    return this.view(kind).holds(id);
  }

  /** Evict idle threads (`idleMs`), or every one that may go (`pressure`: memory is short). */
  sweep(options: { pressure?: boolean } = {}): number {
    if (this.holding > 0) return 0;
    const before = this.evictions;
    const idleBefore = this.now() - this.limits.idleMs;
    for (const [threadId, slot] of [...this.slots]) if (options.pressure || slot.usedAt <= idleBefore) this.evict(threadId, slot);
    return this.evictions - before;
  }

  /** Evict every thread that may go: tests use it after each step, so every read after it is read back from disk. */
  evictAll(): void {
    if (this.holding > 0) return;
    for (const [threadId, slot] of [...this.slots]) this.evict(threadId, slot);
  }

  /** The thread was deleted: it leaves memory whatever holds it, and nothing of it is worked out. */
  forget(threadId: string): void {
    const slot = this.slots.get(threadId);
    if (slot) this.evict(threadId, slot, true);
  }

  clear(): void {
    this.slots.clear();
    this.newest = null;
    this.busyThreads.clear();
    this.bytes = 0;
    this.messages.clear();
    this.questions.clear();
  }

  stats(): { threads: number; bytes: number; reads: number; evictions: number } {
    return { threads: this.slots.size, bytes: this.bytes, reads: this.reads, evictions: this.evictions };
  }

  private view<K extends InboxCachedKind>(kind: K): InboxRecordView<InboxCachedRecords[K]> {
    return (kind === "message" ? this.messages : this.questions) as InboxRecordView<InboxCachedRecords[K]>;
  }

  private place<K extends InboxCachedKind>(slot: Slot, kind: K, id: string, record: InboxCachedRecords[K], bytes: number): void {
    const sizes = slot.records[kind];
    const was = sizes.get(id) ?? 0;
    sizes.set(id, bytes);
    slot.bytes += bytes - was;
    this.bytes += bytes - was;
    this.view(kind).put(id, record, slot);
  }

  private load(threadId: string): void {
    const slot: Slot = { threadId, state: "loading", records: { message: new Map(), question: new Map() }, bytes: 0, usedAt: this.now(), unbacked: new Set() };
    this.slots.set(threadId, slot);
    this.newest = slot;
    try {
      this.source.read(threadId, (kind, id, record, bytes) => this.place(slot, kind, id, record, bytes * ESTIMATE_PER_LINE_BYTE));
    } catch (error) {
      this.evict(threadId, slot, true);
      throw error;
    }
    this.reads++;
    slot.state = "resident";
  }

  /** Back under the limits, least recently used first; `keep`: the thread just read or written. */
  private trim(keep: string | null): void {
    if (this.holding > 0) return;
    const within = () => (this.replay ? this.bytes <= this.limits.maxBytes : this.slots.size <= this.limits.maxThreads && this.bytes <= this.limits.maxBytes);
    if (within()) return;
    // The live map, not a copy: copying every slot on each trim made a replay with a wide window quadratic.
    for (const [threadId, slot] of this.slots) {
      if (within()) return;
      if (threadId !== keep) this.evict(threadId, slot);
    }
  }

  private evict(threadId: string, slot: Slot, force = false): void {
    if (!force && (slot.unbacked.size > 0 || slot.state === "loading" || this.busyThreads.has(threadId) || this.source.pinned(threadId))) return;
    if (!force && this.source.leaving) {
      this.holding++;
      try {
        this.source.leaving(threadId);
      } finally {
        this.holding--;
      }
      if (this.slots.get(threadId) !== slot) return;
    }
    for (const id of slot.records.message.keys()) this.messages.drop(id);
    for (const id of slot.records.question.keys()) this.questions.drop(id);
    this.bytes -= slot.bytes;
    this.slots.delete(threadId);
    if (this.newest === slot) this.newest = null;
    if (!force) this.evictions++;
  }
}
