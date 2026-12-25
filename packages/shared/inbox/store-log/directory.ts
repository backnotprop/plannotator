/**
 * Where every record's latest line is, packed: one entry per record in typed arrays (its id's 64-bit hash, kind,
 * thread, file, the byte range of its latest line, its first and latest seq, flags), so the store can find a record,
 * walk a thread's records in order or list what changed after a seq without holding the records.
 *
 * Kept by `InboxStore.apply`: the event log's catch-up (`eachChangeSince`) and the idempotency keys read it. Ids are kept as a 64-bit hash: at a
 * million records the chance two share one is about 3 in 100 million, and a reader that loads the line by its place
 * confirms the id anyway.
 */
import type { InboxLine } from "@plannotator/core/inbox-types";
import type { InboxLinePlace } from "./log";

const KINDS = ["project", "message", "question", "annotation", "card", "steps", "thread_pull", "initiative", "scheduled", "swarm", "ask"] as const;
export type InboxDirectoryKind = (typeof KINDS)[number];
const KIND_CODE = new Map<string, number>(KINDS.map((kind, code) => [kind, code]));
const MESSAGE = KIND_CODE.get("message")!;

/** The record is gone (its thread or project was deleted): skipped by every read, its slot kept for probing. */
const GONE = 1;
/** Its latest line only adds page actions to the lines before it: the record is those lines together. */
export const DIRECTORY_PARTIAL = 2;

let lastLow = 0;
/** cyrb53's two lanes over a record's kind and id, both kept: the high lane is returned, the low one left in `lastLow`. */
function hash64(kind: number, text: string): number {
  let h1 = 0xdeadbeef ^ Math.imul(kind + 1, 0x9e3779b1);
  let h2 = 0x41c6ce57 ^ Math.imul(kind + 1, 0x85ebca77);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  lastLow = h2 >>> 0;
  return h1 >>> 0;
}

function grown<T extends Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array>(array: T, size: number): T {
  const next = new (array.constructor as new (n: number) => T)(size);
  next.set(array.length > size ? array.subarray(0, size) : array);
  return next;
}

/** Room for `used` and an eighth more: what `trim` leaves, and half again is what a full array grows to. */
const roomFor = (used: number): number => Math.max(1024, used + (used >> 3));

export class InboxRecordDirectory {
  private count = 0;
  private hashHigh = new Uint32Array(1024);
  private hashLow = new Uint32Array(1024);
  private kind = new Uint8Array(1024);
  private flags = new Uint8Array(1024);
  private head = new Uint16Array(1024);
  private thread = new Int32Array(1024);
  /** The next record of the same thread, by first seq; -1 for the last. */
  private next = new Int32Array(1024);
  private file = new Uint32Array(1024);
  private offset = new Float64Array(1024);
  private length = new Uint32Array(1024);
  private firstSeq = new Float64Array(1024);
  private latestSeq = new Float64Array(1024);
  /** Open addressing over the id hashes: each slot an entry, -1 for none. */
  private slots = new Int32Array(2048).fill(-1);
  private readonly files: string[] = [];
  private readonly fileIds = new Map<string, number>();
  private readonly threadIds: string[] = [];
  private readonly threadOrdinals = new Map<string, number>();
  private threadHead = new Int32Array(256);
  private threadTail = new Int32Array(256);
  /** Each thread's messages, counted: a thread with none is not one the store lists. */
  private threadMessages = new Int32Array(256);
  private messageThreads = 0;
  /** Each thread's newest message time (ms), as the store notes it (`noteThreadTime`). */
  private threadLastAt = new Float64Array(256);
  /** Every put, in the order applied (seq order): an entry, and the seq it was put at. Only `orderAt`'s position is current. */
  private order = new Int32Array(1024);
  private orderSeq = new Float64Array(1024);
  private orderCount = 0;
  /** Each entry's current position in `order`. */
  private orderAt = new Int32Array(1024);
  /** False once a put came with a lower seq than the one before it: then `seek` starts at the beginning. */
  private ordered = true;
  /** Moves when `order` is compacted, so a reader holding a position seeks again. */
  private compactions = 0;

  /** The record's entry, or -1. */
  find(kind: InboxDirectoryKind, id: string): number {
    const high = hash64(KIND_CODE.get(kind)!, id);
    return this.lookup(high, lastLow);
  }

  /**
   * A line applied as the record's latest: a new entry for a new record (`thread`: the thread it belongs to, fixed
   * from then on), else the place and latest seq move. `place` unknown: a log that keeps no files.
   */
  put(line: InboxLine, thread: string | null, place: InboxLinePlace | undefined, partial: boolean, storedHead = 0): number {
    const kind = KIND_CODE.get(line.kind)!;
    const high = hash64(kind, line.id);
    const low = lastLow;
    let entry = this.lookup(high, low);
    if (entry < 0) entry = this.add(high, low, kind, thread, line.seq);
    this.latestSeq[entry] = line.seq;
    this.pushOrder(entry, line.seq);
    this.flags[entry] = partial ? this.flags[entry]! | DIRECTORY_PARTIAL : this.flags[entry]! & ~DIRECTORY_PARTIAL;
    this.head[entry] = storedHead;
    if (place) this.locate(entry, place);
    else {
      this.file[entry] = 0xffffffff;
      this.offset[entry] = -1;
      this.length[entry] = 0;
    }
    return entry;
  }

  /** Move a record's line (its file was rewritten). */
  locate(entry: number, place: InboxLinePlace): void {
    let file = this.fileIds.get(place.file);
    if (file === undefined) {
      file = this.files.push(place.file) - 1;
      this.fileIds.set(place.file, file);
    }
    this.file[entry] = file;
    this.offset[entry] = place.offset;
    this.length[entry] = place.length;
  }

  /** Every place in `file` moves to `offsetOf(offset)` (a compaction put a copy in its place). */
  relocateFile(file: string, offsetOf: (offset: number) => number): void {
    const id = this.fileIds.get(file);
    if (id === undefined) return;
    for (let entry = 0; entry < this.count; entry++) if (this.file[entry] === id) this.offset[entry] = offsetOf(this.offset[entry]!);
  }

  /** A deleted record: no read finds it again. */
  forget(kind: InboxDirectoryKind, id: string): void {
    const entry = this.find(kind, id);
    if (entry >= 0) this.flags[entry]! |= GONE;
  }

  /** Every record of a deleted thread, and the thread itself. */
  forgetThread(threadId: string): void {
    const ordinal = this.threadOrdinals.get(threadId);
    if (ordinal === undefined) return;
    for (let entry = this.threadHead[ordinal]!; entry >= 0; entry = this.next[entry]!) this.flags[entry]! |= GONE;
    if (this.threadMessages[ordinal]! > 0) this.messageThreads--;
    this.threadMessages[ordinal] = 0;
    this.threadOrdinals.delete(threadId);
  }

  gone(entry: number): boolean {
    return (this.flags[entry]! & GONE) !== 0;
  }

  kindOf(entry: number): InboxDirectoryKind {
    return KINDS[this.kind[entry]!]!;
  }

  threadOf(entry: number): string | null {
    const ordinal = this.thread[entry]!;
    return ordinal < 0 ? null : this.threadIds[ordinal]!;
  }

  firstSeqOf(entry: number): number {
    return this.firstSeq[entry]!;
  }

  latestSeqOf(entry: number): number {
    return this.latestSeq[entry]!;
  }

  partial(entry: number): boolean {
    return (this.flags[entry]! & DIRECTORY_PARTIAL) !== 0;
  }

  /** A message line whose record is sent as written: the bytes before its record (`{"v":1,…,"record":`); 0 otherwise. */
  storedHead(entry: number): number {
    return this.head[entry]!;
  }

  /** The record's file as a number (`fileName`), -1 when it has none; its line's offset and length. */
  fileOf(entry: number): number {
    const file = this.file[entry]!;
    return file === 0xffffffff ? -1 : file;
  }

  fileName(file: number): string {
    return this.files[file]!;
  }

  offsetOf(entry: number): number {
    return this.offset[entry]!;
  }

  lengthOf(entry: number): number {
    return this.length[entry]!;
  }

  placeOf(entry: number): InboxLinePlace | null {
    const file = this.file[entry]!;
    return file === 0xffffffff ? null : { file: this.files[file]!, offset: this.offset[entry]!, length: this.length[entry]! };
  }

  /** Every record of a kind (deleted ones left out), in the order they were first put. */
  entriesOf(kind: InboxDirectoryKind): number[] {
    const code = KIND_CODE.get(kind)!;
    const out: number[] = [];
    for (let entry = 0; entry < this.count; entry++) if (this.kind[entry] === code && !(this.flags[entry]! & GONE)) out.push(entry);
    return out;
  }

  /** The threads holding a message, in the order their first record came. */
  threadsWithMessages(): string[] {
    const out: string[] = [];
    for (let ordinal = 0; ordinal < this.threadIds.length; ordinal++) if (this.threadMessages[ordinal]! > 0) out.push(this.threadIds[ordinal]!);
    return out;
  }

  /** How many threads hold a message. */
  messageThreadCount(): number {
    return this.messageThreads;
  }

  noteThreadTime(threadId: string, ms: number): void {
    const ordinal = this.threadOrdinals.get(threadId);
    if (ordinal !== undefined && ms > this.threadLastAt[ordinal]!) this.threadLastAt[ordinal] = ms;
  }

  /** The newest message time noted for the thread (ms), 0 when none. */
  threadTime(threadId: string): number {
    const ordinal = this.threadOrdinals.get(threadId);
    return ordinal === undefined ? 0 : this.threadLastAt[ordinal]!;
  }

  hasMessages(threadId: string): boolean {
    const ordinal = this.threadOrdinals.get(threadId);
    return ordinal !== undefined && this.threadMessages[ordinal]! > 0;
  }

  /** A thread's messages, oldest first line first. */
  threadMessageEntries(threadId: string): number[] {
    const ordinal = this.threadOrdinals.get(threadId);
    const out: number[] = [];
    if (ordinal === undefined) return out;
    for (let entry = this.threadHead[ordinal]!; entry >= 0; entry = this.next[entry]!) if (this.kind[entry] === MESSAGE && !(this.flags[entry]! & GONE)) out.push(entry);
    return out;
  }

  /** A thread's records (every kind), oldest first line first. */
  threadEntries(threadId: string): number[] {
    const ordinal = this.threadOrdinals.get(threadId);
    const out: number[] = [];
    if (ordinal === undefined) return out;
    for (let entry = this.threadHead[ordinal]!; entry >= 0; entry = this.next[entry]!) if (!(this.flags[entry]! & GONE)) out.push(entry);
    return out;
  }

  /** The records whose latest line is after `cursor`, in the order their latest lines were applied (seq order). */
  changedSince(cursor: number): number[] {
    const out: number[] = [];
    for (let at = this.seek(cursor); at < this.orderCount; at++) {
      const entry = this.current(at);
      if (entry >= 0 && this.latestSeq[entry]! > cursor) out.push(entry);
    }
    return out;
  }

  /** The first position in the put order that may hold a line after `cursor`. */
  seek(cursor: number): number {
    if (!this.ordered) return 0;
    let low = 0;
    let high = this.orderCount;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.orderSeq[mid]! <= cursor) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** The entry put at position `at` while that put is still its latest (and the record is not gone), else -1. */
  current(at: number): number {
    const entry = this.order[at]!;
    return this.orderAt[entry] === at && !(this.flags[entry]! & GONE) ? entry : -1;
  }

  /** How many positions the put order has; positions past it come as later lines are put. */
  orderLength(): number {
    return this.orderCount;
  }

  /** Changes whenever positions move (a compaction): a reader seeks again from its last seq. */
  orderEpoch(): number {
    return this.compactions;
  }

  /** How many records it holds (deleted ones left out). */
  size(): number {
    let live = 0;
    for (let entry = 0; entry < this.count; entry++) if (!(this.flags[entry]! & GONE)) live++;
    return live;
  }

  /** What its typed arrays take, allocated. */
  bytes(): number {
    const arrays = [this.hashHigh, this.hashLow, this.kind, this.flags, this.head, this.thread, this.next, this.file, this.offset, this.length, this.firstSeq, this.latestSeq, this.slots, this.threadHead, this.threadTail, this.threadMessages, this.threadLastAt, this.order, this.orderSeq, this.orderAt];
    return arrays.reduce((sum, array) => sum + array.byteLength, 0);
  }

  /** Past twice the records, the put order keeps only each entry's current position, in the same order. */
  private pushOrder(entry: number, seq: number): void {
    if (this.orderCount > 0 && seq < this.orderSeq[this.orderCount - 1]!) this.ordered = false;
    if (this.orderCount === this.order.length) {
      if (this.orderCount >= 2 * this.count) this.compactOrder();
      if (this.orderCount === this.order.length) {
        this.order = grown(this.order, this.order.length + (this.order.length >> 1));
        this.orderSeq = grown(this.orderSeq, this.orderSeq.length + (this.orderSeq.length >> 1));
      }
    }
    this.order[this.orderCount] = entry;
    this.orderSeq[this.orderCount] = seq;
    this.orderAt[entry] = this.orderCount++;
  }

  private compactOrder(): void {
    let kept = 0;
    for (let at = 0; at < this.orderCount; at++) {
      const e = this.order[at]!;
      if (this.orderAt[e] !== at) continue;
      this.order[kept] = e;
      this.orderSeq[kept] = this.orderSeq[at]!;
      this.orderAt[e] = kept++;
    }
    if (kept === this.orderCount) return;
    this.orderCount = kept;
    this.compactions++;
  }

  /** Give back the arrays' growth slack once a load is done: an eighth is left, and a full array grows by half. */
  trim(): void {
    this.compactOrder();
    const size = roomFor(this.count);
    if (size < this.kind.length) this.resize(size);
    const order = roomFor(this.orderCount);
    if (order < this.order.length) {
      this.order = grown(this.order, order);
      this.orderSeq = grown(this.orderSeq, order);
    }
  }

  private lookup(high: number, low: number): number {
    const mask = this.slots.length - 1;
    for (let slot = high & mask; ; slot = (slot + 1) & mask) {
      const entry = this.slots[slot]!;
      if (entry < 0) return -1;
      if (this.hashHigh[entry] === high && this.hashLow[entry] === low && !(this.flags[entry]! & GONE)) return entry;
    }
  }

  private add(high: number, low: number, kind: number, thread: string | null, seq: number): number {
    if (this.count === this.kind.length) this.grow();
    if ((this.count + 1) * 2 > this.slots.length) this.rehash(this.slots.length * 2);
    const entry = this.count++;
    this.hashHigh[entry] = high;
    this.hashLow[entry] = low;
    this.kind[entry] = kind;
    this.flags[entry] = 0;
    this.head[entry] = 0;
    this.firstSeq[entry] = seq;
    this.next[entry] = -1;
    this.thread[entry] = thread === null ? -1 : this.joinThread(thread, entry);
    if (kind === MESSAGE && thread !== null && this.threadMessages[this.thread[entry]!]!++ === 0) this.messageThreads++;
    this.place(entry);
    return entry;
  }

  private joinThread(threadId: string, entry: number): number {
    let ordinal = this.threadOrdinals.get(threadId);
    if (ordinal === undefined) {
      ordinal = this.threadIds.push(threadId) - 1;
      this.threadOrdinals.set(threadId, ordinal);
      if (ordinal === this.threadHead.length) {
        this.threadHead = grown(this.threadHead, ordinal * 2);
        this.threadTail = grown(this.threadTail, ordinal * 2);
        this.threadMessages = grown(this.threadMessages, ordinal * 2);
        this.threadLastAt = grown(this.threadLastAt, ordinal * 2);
      }
      this.threadHead[ordinal] = entry;
    } else this.next[this.threadTail[ordinal]!] = entry;
    this.threadTail[ordinal] = entry;
    return ordinal;
  }

  private place(entry: number): void {
    const mask = this.slots.length - 1;
    let slot = this.hashHigh[entry]! & mask;
    while (this.slots[slot]! >= 0) slot = (slot + 1) & mask;
    this.slots[slot] = entry;
  }

  private rehash(size: number): void {
    this.slots = new Int32Array(size).fill(-1);
    for (let entry = 0; entry < this.count; entry++) this.place(entry);
  }

  private grow(): void {
    this.resize(this.kind.length + (this.kind.length >> 1));
  }

  private resize(size: number): void {
    if (size === this.kind.length) return;
    this.hashHigh = grown(this.hashHigh, size);
    this.hashLow = grown(this.hashLow, size);
    this.kind = grown(this.kind, size);
    this.flags = grown(this.flags, size);
    this.head = grown(this.head, size);
    this.thread = grown(this.thread, size);
    this.next = grown(this.next, size);
    this.file = grown(this.file, size);
    this.offset = grown(this.offset, size);
    this.length = grown(this.length, size);
    this.firstSeq = grown(this.firstSeq, size);
    this.latestSeq = grown(this.latestSeq, size);
    this.orderAt = grown(this.orderAt, size);
  }
}
